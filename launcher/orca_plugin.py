"""Install the local UI page in SmartPrint's own Orca data directory.

Uses Orca's published single-file plugin format and native Pages capability.
Never changes the user's normal Orca profile or plugins.
"""
from __future__ import annotations

import html
import json
from pathlib import Path


def install_device_page(profile_root: Path, url: str) -> Path:
    directory = profile_root / 'orca_plugins' / 'smartprint_device'
    directory.mkdir(parents=True, exist_ok=True)
    page = ('<!doctype html><html><head><meta charset="utf-8"></head>'
            '<body style="margin:0"><iframe title="SmartPrint Marlin device" '
            f'src="{html.escape(url, quote=True)}" '
            'style="position:fixed;inset:0;width:100%;height:100%;border:0"></iframe></body></html>')
    source = '''# /// script
# requires-python = ">=3.12"
# [tool.orcaslicer.plugin]
# name = "SmartPrint AI"
# description = "Local Marlin control and Obico AI interface."
# author = "SmartPrint AI Studio"
# version = "0.1.0"
# ///
import orca

class SmartPrintPage(orca.pages.PagesPluginCapabilityBase):
    def get_name(self):
        return "SmartPrint AI"

    def get_ui(self):
        return PAGE

@orca.plugin
class SmartPrint(orca.base):
    def register_capabilities(self):
        orca.register_capability(SmartPrintPage)
'''
    (directory / 'smartprint_device.py').write_text(source+'\nPAGE = '+repr(page)+'\n',encoding='utf-8')
    state_path = directory / '.install_state.json'
    # This is our packaged local page; it requests no filesystem/process/network
    # Python permissions. The web frame connects directly to the loopback UI.
    state = {'installed_from':'local','installed_version':'0.1.0','plugin_name':'SmartPrint AI',
             'enabled':True,'capabilities':[{'SmartPrint AI':True}], 'permissions':{}}
    state_path.write_text(json.dumps(state,indent=2),encoding='utf-8')
    return directory
