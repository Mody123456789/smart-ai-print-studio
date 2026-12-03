"""Pytest session configuration to isolate settings file from user AppData."""
import os
import shutil
import tempfile

_TEST_SETTINGS_DIR = tempfile.mkdtemp(prefix="smartprint_pytest_settings_")
os.environ.setdefault("SMARTPRINT_SETTINGS_PATH", os.path.join(_TEST_SETTINGS_DIR, "settings.json"))


def pytest_sessionfinish(session, exitstatus):
    shutil.rmtree(_TEST_SETTINGS_DIR, ignore_errors=True)
