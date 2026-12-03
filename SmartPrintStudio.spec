# -*- mode: python ; coding: utf-8 -*-
import os

block_cipher = None
root_dir = r"D:\capstone 2027"

added_files = [
    (os.path.join(root_dir, "frontend", "dist"), "frontend/dist"),
    (os.path.join(root_dir, "assets", "models", "obico", "model-weights.onnx"), "assets/models/obico"),
    (os.path.join(root_dir, "assets", "branding"), "assets/branding"),
    (os.path.join(root_dir, "orca_runtime_v2.5.2") if os.path.isdir(os.path.join(root_dir, "orca_runtime_v2.5.2")) else os.path.join(root_dir, "orca_runtime"), "orca_runtime"),
    (os.path.join(root_dir, "docs", "orca-fork.md"), "docs"),
    (os.path.join(root_dir, "patches"), "patches"),
]

uploads_dir = os.path.join(root_dir, "uploads")
if os.path.isdir(uploads_dir):
    # Package sample models, never a user's imported projects or test uploads.
    for fname in ("3DBenchy.stl", "3D_Benchy_Calibration.stl", "OrcaCube_v2.stl",
                  "Voron_Design_Cube_v7.stl", "calicat.stl", "Stanford_Bunny.stl",
                  "OrcaToleranceTest.stl", "Orca_stringhell.stl", "Temperature_Tower_PLA.stl"):
        fpath = os.path.join(uploads_dir, fname)
        if os.path.isfile(fpath) and fname.lower().endswith(".stl"):
            added_files.append((fpath, "uploads"))

orca_images_dir = os.path.join(root_dir, ".vendor", "OrcaSlicer", "resources", "images")
if os.path.isdir(orca_images_dir):
    added_files.append((orca_images_dir, ".vendor/OrcaSlicer/resources/images"))

# The app's profile picker and bed textures must work without an installed Orca.
orca_profiles_dir = os.path.join(root_dir, ".vendor", "OrcaSlicer", "resources", "profiles")
if os.path.isdir(orca_profiles_dir):
    added_files.append((orca_profiles_dir, ".vendor/OrcaSlicer/resources/profiles"))

a = Analysis(
    [os.path.join(root_dir, "launcher", "app.py")],
    pathex=[root_dir],
    binaries=[],
    datas=added_files,
    hiddenimports=[
        "uvicorn",
        "uvicorn.logging",
        "uvicorn.loops",
        "uvicorn.loops.auto",
        "uvicorn.protocols",
        "uvicorn.protocols.http",
        "uvicorn.protocols.http.auto",
        "uvicorn.protocols.websockets",
        "uvicorn.protocols.websockets.auto",
        "uvicorn.lifespan",
        "uvicorn.lifespan.on",
        "fastapi",
        "starlette",
        "starlette.staticfiles",
        "onnxruntime",
        "cv2",
        "numpy",
        "serial",
        "serial.tools",
        "serial.tools.list_ports",
        "webview",
        "webview.platforms.winforms",
        "webview.platforms.edgechromium",
        "pydantic",
        "backend",
        "backend.config",
        "backend.config.app_settings",
        "backend.comm",
        "backend.comm.marlin_comm",
        "backend.comm.mock_printer",
        "backend.comm.protocol",
        "backend.ai",
        "backend.ai.detector",
        "backend.ai.supervisor",
        "backend.slicer",
        "backend.slicer.engine",
        "backend.slicer.advanced_slicer",
        "backend.slicer.profile_manager",
        "backend.slicer.orca_cli",
        "backend.slicer.gcode_parser",
        "backend.api",
        "backend.api.server",
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "tkinter",
        "matplotlib",
        "scipy",
        "torch",
        "tensorflow",
        "sklearn",
        "pandas",
        "h5py",
        "ml_dtypes",
        "IPython",
        "tensorboard",
        "pytest",
    ],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="SmartPrintStudio",
    icon=os.path.join(root_dir, "assets", "branding", "logo.ico"),
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=True,
    upx_exclude=[],
    name="SmartPrintStudio",
)
