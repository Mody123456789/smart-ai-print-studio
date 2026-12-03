#!/usr/bin/env bash
# =============================================================================
# SmartPrint AI - Raspberry Pi / Linux Systemd Auto-Start Installer
# Capstone Project: SmartPrint AI - Prusa i3 Failure Detection
# =============================================================================

set -e

echo "======================================================================"
echo " SmartPrint AI - Raspberry Pi / Linux Service Installer"
echo "======================================================================"

# Determine project directory (root of repository)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
SERVICE_NAME="smartprint-ai"
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"

# Identify the target user (the non-root user running sudo, or current user)
if [ -n "${SUDO_USER}" ]; then
    TARGET_USER="${SUDO_USER}"
else
    TARGET_USER="$(whoami)"
fi

echo "[INFO] Project Directory : ${PROJECT_DIR}"
echo "[INFO] Target Service User: ${TARGET_USER}"

# -----------------------------------------------------------------------------
# 1. Dependency Validation
# -----------------------------------------------------------------------------
echo -e "\n--- Checking System Dependencies ---"

# Check Python version (>= 3.10)
PYTHON_BIN=""
if [ -x "${PROJECT_DIR}/.venv/bin/python" ]; then
    PYTHON_BIN="${PROJECT_DIR}/.venv/bin/python"
elif command -v python3 &>/dev/null; then
    PYTHON_BIN="$(command -v python3)"
else
    echo "[ERROR] Python 3 is not installed."
    exit 1
fi

PY_VER="$("${PYTHON_BIN}" -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')"
PY_MAJOR="$(echo "${PY_VER}" | cut -d. -f1)"
PY_MINOR="$(echo "${PY_VER}" | cut -d. -f2)"

echo "[OK] Found Python binary: ${PYTHON_BIN} (v${PY_VER})"
if [ "${PY_MAJOR}" -lt 3 ] || ([ "${PY_MAJOR}" -eq 3 ] && [ "${PY_MINOR}" -lt 10 ]); then
    echo "[ERROR] Python 3.10 or higher is required. Found Python ${PY_VER}."
    exit 1
fi

# Check system packages on Debian/Ubuntu/Raspberry Pi OS
REQUIRED_PKGS=("libgl1" "libglib2.0-0" "v4l-utils")
MISSING_PKGS=()

for pkg in "${REQUIRED_PKGS[@]}"; do
    if command -v dpkg &>/dev/null && ! dpkg -s "${pkg}" &>/dev/null; then
        MISSING_PKGS+=("${pkg}")
    fi
done

if [ ${#MISSING_PKGS[@]} -gt 0 ]; then
    echo "[WARNING] Missing required system libraries: ${MISSING_PKGS[*]}"
    if [ "$(id -u)" -eq 0 ] && command -v apt-get &>/dev/null; then
        echo "[INFO] Installing missing system packages via apt-get..."
        apt-get update -y
        apt-get install -y "${MISSING_PKGS[@]}"
    else
        echo "[ACTION REQUIRED] Please install missing packages using:"
        echo "  sudo apt-get update && sudo apt-get install -y ${MISSING_PKGS[*]}"
    fi
else
    echo "[OK] All required system libraries present (libgl1, libglib2.0-0, v4l-utils)."
fi

# -----------------------------------------------------------------------------
# 2. Permission Setup
# -----------------------------------------------------------------------------
echo -e "\n--- Setting Execution Permissions ---"
chmod +x "${PROJECT_DIR}/launcher/app_launcher.py" 2>/dev/null || true
chmod +x "${PROJECT_DIR}/scripts/install_pi.sh" 2>/dev/null || true
echo "[OK] Execution permissions applied."

# -----------------------------------------------------------------------------
# 3. Configure Systemd Service File
# -----------------------------------------------------------------------------
echo -e "\n--- Configuring Systemd Service ---"

if [ "$(id -u)" -ne 0 ]; then
    echo "[ERROR] Root privileges required to configure systemd."
    echo "Please re-run this script with sudo: sudo bash scripts/install_pi.sh"
    exit 1
fi

cat > "${SERVICE_FILE}" <<EOF
[Unit]
Description=SmartPrint AI - Prusa i3 Failure Detection Service
After=network.target octoprint.service
Wants=network.target

[Service]
Type=simple
User=${TARGET_USER}
WorkingDirectory=${PROJECT_DIR}
ExecStart=${PYTHON_BIN} ${PROJECT_DIR}/launcher/app_launcher.py --port 5000 --headless
Restart=on-failure
RestartSec=5s
KillMode=mixed
TimeoutStopSec=10
StandardOutput=journal
StandardError=journal
Environment=PYTHONUNBUFFERED=1
Environment=PORT=5000

[Install]
WantedBy=multi-user.target
EOF

echo "[OK] Service definition written to: ${SERVICE_FILE}"

# Reload systemd daemon
systemctl daemon-reload
echo "[OK] Systemd daemon reloaded."

# -----------------------------------------------------------------------------
# 4. Instructions & Next Steps
# -----------------------------------------------------------------------------
echo -e "\n======================================================================"
echo " Service Installation Complete!"
echo "======================================================================"
echo "To enable and start SmartPrint AI automatically on boot, run:"
echo ""
echo "    sudo systemctl enable --now ${SERVICE_NAME}"
echo ""
echo "Useful Commands:"
echo "  Check Service Status : sudo systemctl status ${SERVICE_NAME}"
echo "  View Live Logs       : journalctl -u ${SERVICE_NAME} -f"
echo "  Restart Service      : sudo systemctl restart ${SERVICE_NAME}"
echo "  Stop Service         : sudo systemctl stop ${SERVICE_NAME}"
echo "======================================================================"
