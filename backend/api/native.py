"""Native Orca entry point used by web tools that require the full editor."""
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from launcher.native_orca import launch_native

router = APIRouter()


class NativeRequest(BaseModel):
    filename: str | None = None


@router.post("/api/app/native")
def open_native(payload: NativeRequest, request: Request):
    from backend.api.server import UPLOAD_DIR

    model = None
    if payload.filename:
        if Path(payload.filename).name != payload.filename:
            raise HTTPException(400, "Use an uploaded model filename")
        model = str(Path(UPLOAD_DIR) / payload.filename)
        if not Path(model).is_file():
            raise HTTPException(404, "Model file not found")
    try:
        # request.base_url contains the actual listening port in desktop mode.
        return launch_native(str(request.base_url), model)
    except FileNotFoundError as exc:
        raise HTTPException(503, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
