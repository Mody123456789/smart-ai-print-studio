"""Compatibility entry point for the current Smart AI Print Studio desktop proof.

The former native-Orca-window assertion was superseded by the user's own-UI
requirement. This runs the actual packaged SmartPrint interface and engine check.
"""
from verify_smartprint_desktop import ROOT, verify


if __name__ == '__main__':
    verify(evidence=ROOT / 'docs/verification/marlin-workflow/desktop')
    print('SMARTPRINT_DESKTOP_BUNDLE_VERIFIED')
