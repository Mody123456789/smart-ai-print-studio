"""Configuration package for SmartPrint AI Controller."""
from backend.config.app_settings import (
    DEFAULT_SETTINGS,
    VALID_BAUDRATES,
    VALID_CONNECTIONS,
    get_settings,
    get_settings_path,
    save_settings,
    update_settings,
    validate_settings,
)

__all__ = [
    "DEFAULT_SETTINGS",
    "VALID_BAUDRATES",
    "VALID_CONNECTIONS",
    "get_settings",
    "get_settings_path",
    "save_settings",
    "update_settings",
    "validate_settings",
]
