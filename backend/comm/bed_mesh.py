"""Collect indexed Marlin bilinear reports without publishing partial grids."""
import math
import re
from typing import List, Optional


class BedMeshReport:
    def __init__(self):
        self.reset()

    def reset(self):
        self._active = False
        self._invalid = False
        self._columns: Optional[int] = None
        self._rows: List[List[float]] = []

    def feed(self, line: str):
        text = line.strip()
        if text.lower() == "bilinear leveling grid:":
            self.reset()
            self._active = True
            return
        if not self._active or self._invalid or not text:
            return
        tokens = text.split()
        if self._columns is None:
            if all(re.fullmatch(r"\d+", token) for token in tokens):
                if len(tokens) < 2 or len(tokens) > 128 or list(map(int, tokens)) != list(range(len(tokens))):
                    self._invalid = True
                else:
                    self._columns = len(tokens)
            return
        # Temperature, busy, and final position reports may interleave with rows.
        if not re.fullmatch(r"\d+", tokens[0]):
            return
        if int(tokens[0]) != len(self._rows) or len(tokens) != self._columns + 1 or len(self._rows) >= 128:
            self._invalid = True
            return
        try:
            values = [float(token) for token in tokens[1:]]
        except ValueError:
            self._invalid = True
            return
        if not all(math.isfinite(value) for value in values):
            self._invalid = True
            return
        self._rows.append(values)

    def finish(self) -> Optional[List[List[float]]]:
        """Commit only when the containing command receives its valid ACK."""
        result = self._rows if self._active and not self._invalid and len(self._rows) >= 2 else None
        self.reset()
        return result
