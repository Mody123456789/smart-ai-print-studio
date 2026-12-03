"""Prove ordinary portable and explicit raw exports with real files and real Orca.

Uses isolated source frontend/API settings, uploads, browser, disabled camera and
guarded physical serial. The original wall file is only read, never rewritten.
No existing application window or physical printer is used.
"""
from __future__ import annotations

import argparse
from email.message import Message
import hashlib
import json
from pathlib import Path
import sys
import time
from urllib.parse import quote, unquote, urlsplit

from playwright.sync_api import expect, sync_playwright
from verify_prepare_tab_return import ROOT, isolated_browser_app
from verify_smartprint_desktop import tiny_cube


SOURCE = Path(r"C:\Users\Ahmed Shaltout\AppData\Local\SmartPrintAI\uploads\plate_1_1795595360590_f700f75d3d53_orca_sliced.gcode")
SOURCE_SHA256 = "6b4de6e03141d2b5657978f6f838eec6472adec68dddddd3ae05ee15eb40342a"
EVIDENCE = ROOT / "docs/verification/stability-default-export/export-ui"


def commands(content):
    return [line for line in content.removeprefix(b"\xef\xbb\xbf").splitlines()
            if line.strip() and not line.lstrip().startswith(b";")]


def sha256(content):
    return hashlib.sha256(content).hexdigest()


def disposition_filename(value):
    header = Message()
    header["Content-Disposition"] = value
    return unquote(header.get_filename() or "")


def download_api(page, api_base, filename, mode):
    path = "/api/files/download/" + quote(filename, safe="")
    response = page.context.request.get(api_base + path + (f"?format={mode}" if mode else ""))
    assert response.ok, (response.status, response.text()[:1000])
    assert disposition_filename(response.headers.get("content-disposition", "")) == filename, response.headers
    return response.body()


def portable_export(page, evidence, label, *, filename=None, trigger=None):
    """Capture the real ordinary button's preflight and browser download."""
    with page.expect_response(lambda response: "/api/files/export-info/" in response.url
                              and urlsplit(response.url).query == "format=portable", timeout=180000) as pending_info:
        with page.expect_download(timeout=180000) as pending_download:
            (trigger or (lambda: page.get_by_role("button", name="Export G-code file", exact=True).first.click()))()
    response = pending_info.value
    assert response.ok, (response.status, response.text()[:1000])
    info = response.json()
    filename = filename or info["filename"]
    assert info["success"] and info["format"] == "portable" and info["printer_commands_preserved"], info
    assert info["filename"] == filename and not filename.endswith("_prusa_compatible.gcode"), info
    assert unquote(urlsplit(response.url).path.rsplit("/", 1)[-1]) == filename
    download = pending_download.value
    assert download.failure() is None and download.suggested_filename == filename, download.suggested_filename
    assert urlsplit(download.url).query == "format=portable", download.url
    destination = evidence / (label + ".gcode")
    download.save_as(destination)
    content = destination.read_bytes()
    notice = page.get_by_role("status", name="G-code export notice", exact=True)
    expect(notice).to_be_visible()
    expect(notice).to_contain_text("commands are unchanged")
    return content, {"filename": filename, "preflight_url": response.url, "download_url": download.url,
                     "sha256": sha256(content), "bytes": len(content), "notice": notice.inner_text(),
                     "metadata": info}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-gcode", type=Path, default=SOURCE)
    parser.add_argument("--evidence", type=Path, default=EVIDENCE)
    args = parser.parse_args()
    source, evidence = args.source_gcode.resolve(), args.evidence.resolve()
    original = source.read_bytes()
    assert sha256(original) == SOURCE_SHA256, "Expected the unchanged real wall G-code fixture"
    evidence.mkdir(parents=True, exist_ok=True)
    report = {"verified": False, "kind": "isolated-source-browser-real-ordinary-downloads-and-real-orca",
              "started_at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
              "source_path": str(source), "source_sha256": sha256(original),
              "state_isolated": True, "packaged_executable": False, "failures": []}
    errors, printer_requests, native_handoffs, page_requests = [], [], [], []
    pages = []
    try:
        with isolated_browser_app(evidence) as app, sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)

            def new_page():
                page = browser.new_page(viewport={"width": 1600, "height": 1020}, accept_downloads=True)
                pages.append(page)
                page.on("pageerror", lambda error: errors.append(str(error)))

                def observe(request):
                    page_requests.append({"method": request.method, "url": request.url})
                    if "/api/printer/connect" in request.url or "/api/files/print/" in request.url:
                        printer_requests.append(request.url)
                    if "/api/slicer/launch_native" in request.url:
                        native_handoffs.append(request.url)
                page.on("request", observe)
                page.goto(app["base"], wait_until="domcontentloaded")
                page.locator('button[title*="Add Model"]').first.wait_for(timeout=45000)
                return page

            try:
                page = new_page()
                with page.expect_response(lambda response: "/api/files/preview/" in response.url, timeout=180000) as imported:
                    page.get_by_test_id("gcode-file-input").set_input_files(source)
                assert imported.value.ok, imported.value.text()[:1000]
                imported_result = imported.value.json()
                filename = imported_result["filename"]
                expect(page.locator('[data-tour="preview-legend"]')).to_be_visible(timeout=180000)
                ordinary, ordinary_report = portable_export(page, evidence, "ordinary-cached-export", filename=filename)
                assert commands(ordinary) == commands(original), "Ordinary cached export changed printer commands"
                assert b"; bed_shape = 0x0,250x0,250x210,0x210" in ordinary
                assert b";TYPE:External perimeter" in ordinary
                assert b"; generated by OrcaSlicer" in ordinary
                assert b"; generated by PrusaSlicer " not in ordinary
                assert download_api(page, app["api_base"], filename, "portable") == ordinary
                assert download_api(page, app["api_base"], filename, None) == original
                page.screenshot(path=str(evidence / "ordinary-cached-export.png"))
                page.get_by_role("button", name="Dismiss export notice", exact=True).click()
                page.locator('button[title="Output Options"]').click()
                with page.expect_download() as raw_pending:
                    page.get_by_role("button", name="Export original G-code (raw)", exact=True).click()
                raw_download = raw_pending.value
                assert raw_download.suggested_filename == filename
                assert urlsplit(raw_download.url).query == "format=native", raw_download.url
                raw_path = evidence / "explicit-original-raw.gcode"
                raw_download.save_as(raw_path)
                assert raw_path.read_bytes() == original
                assert download_api(page, app["api_base"], filename, "native") == original
                after_raw, after_raw_report = portable_export(page, evidence, "ordinary-after-raw", filename=filename)
                assert after_raw == ordinary, "Explicit raw action changed the next ordinary export"
                page.screenshot(path=str(evidence / "ordinary-after-raw.png"))
                assert not any("/api/slicer/advanced_slice" in item["url"] for item in page_requests)
                report.update(ordinary_cached={**ordinary_report, "bed_shape_mm": [250, 210],
                                                "executable_lines": len(commands(original)), "commands_identical": True},
                              raw_export={"filename": filename, "download_url": raw_download.url,
                                          "sha256": sha256(original), "exact_original_bytes": True},
                              ordinary_after_raw={**after_raw_report, "identical_to_first_ordinary": True},
                              imported_stability_coverage=imported_result["stability"]["coverage"],
                              unqualified_download_exact_original=True)

                minimal = b"; generated by OrcaSlicer 2.5.2\nM83\nG1 X10 Y10 Z.2\n;LAYER_CHANGE\n;Z:.2\n;TYPE:Outer wall\nG1 X20 E1\n"
                with page.expect_response(lambda response: "/api/files/preview/" in response.url, timeout=30000) as imported_minimal:
                    page.get_by_test_id("gcode-file-input").set_input_files({"name": "metadata-light.gcode", "mimeType": "text/plain", "buffer": minimal})
                assert imported_minimal.value.ok
                expect(page.get_by_role("button", name="Preview", exact=True)).to_have_attribute("data-active", "true")
                expect(page.get_by_title(imported_minimal.value.json()["filename"], exact=True)).to_be_visible()
                downloads = []
                page.on("download", lambda download: downloads.append(download.suggested_filename))
                before = len(page_requests)
                with page.expect_response(lambda response: "/api/files/export-info/" in response.url, timeout=30000) as rejected:
                    page.get_by_role("button", name="Export G-code file", exact=True).first.click()
                assert rejected.value.status == 400, rejected.value.text()
                alert = page.get_by_role("alert").filter(has_text="requires valid embedded")
                expect(alert).to_be_visible()
                page.wait_for_timeout(500)
                rejected_requests = page_requests[before:]
                assert not downloads and not any("/api/files/download/" in item["url"] for item in rejected_requests)
                page.screenshot(path=str(evidence / "unsupported-metadata-error.png"))
                report["unsupported_metadata"] = {"visible_error": alert.inner_text(), "status": 400,
                                                   "downloads": downloads, "download_requests": 0}

                # A new app page has no cached output. Export itself must invoke real
                # advanced_slice before the ordinary portable metadata/download path.
                page = new_page()
                page.locator('input[type=file][accept*="stl"]').first.set_input_files({
                    "name": "ordinary-export-proof.stl", "mimeType": "model/stl", "buffer": tiny_cube()})
                page.wait_for_function("window.__sceneSnapshot?.objects.length === 1", timeout=30000)
                before = len(page_requests)
                with page.expect_response(lambda response: response.url.endswith("/api/slicer/advanced_slice"), timeout=180000) as sliced:
                    fresh, fresh_report = portable_export(page, evidence, "ordinary-fresh-stl-export")
                assert sliced.value.ok, sliced.value.text()[:1000]
                result = sliced.value.json()
                assert result["success"] and "orca" in result.get("engine", "").lower(), result
                assert 0 < result["total_layers"] < 30 and 6 < result["dimensions"]["width"] < 12, result["dimensions"]
                assert result["filename"] == fresh_report["filename"]
                raw_slice = download_api(page, app["api_base"], result["filename"], "native")
                assert b"generated by OrcaSlicer" in raw_slice and b"\nG1 " in raw_slice
                assert commands(fresh) == commands(raw_slice), "Ordinary fresh export changed real sliced printer commands"
                assert download_api(page, app["api_base"], result["filename"], "portable") == fresh
                assert download_api(page, app["api_base"], result["filename"], None) == raw_slice
                slice_requests = [item for item in page_requests[before:] if "/api/slicer/advanced_slice" in item["url"]]
                assert len(slice_requests) == 1, slice_requests
                (evidence / "ordinary-fresh-stl-native-source.gcode").write_bytes(raw_slice)
                expect(page.get_by_role("button", name="Preview", exact=True)).to_have_attribute("data-active", "true")
                expect(page.locator('[data-tour="preview-layer-slider"]')).to_be_visible(timeout=30000)
                page.screenshot(path=str(evidence / "ordinary-fresh-stl-export.png"))
                report["fresh_stl_export"] = {**fresh_report, "prior_slice_button_clicks": 0,
                                               "advanced_slice_requests": len(slice_requests),
                                               "engine": result["engine"], "total_layers": result["total_layers"],
                                               "dimensions": result["dimensions"], "raw_sha256": sha256(raw_slice),
                                               "commands_identical": True, "executable_lines": len(commands(raw_slice)),
                                               "stability_coverage": result["stability"]["coverage"]}
                assert not errors and not printer_requests and not native_handoffs
                assert not app["physical_attempts"].exists()
                report["physical_serial_opens"] = 0
            except Exception:
                if pages:
                    pages[-1].screenshot(path=str(evidence / "failure.png"))
                    (evidence / "failure-dom.txt").write_text(pages[-1].locator("body").inner_text(), encoding="utf8")
                raise
            finally:
                browser.close()
        assert source.read_bytes() == original, "Original real wall file was modified"
        report.update(verified=True, original_source_unchanged=True)
    except Exception as error:
        report["failures"].append(str(error))
        raise
    finally:
        report.update(page_errors=errors, printer_requests=printer_requests, native_handoffs=native_handoffs,
                      export_requests=[item for item in page_requests if "/api/files/export-info/" in item["url"] or "/api/files/download/" in item["url"]])
        (evidence / "export-results.json").write_text(json.dumps(report, indent=2), encoding="utf8")
    print("DEFAULT_GCODE_EXPORT_VERIFIED")


if __name__ == "__main__":
    main()
