# Smart AI Print Studio
## Scientific Project Overview and User Guide

### Project at a glance

**Project name:** Smart AI Print Studio (also referred to in the code as SmartPrint AI Controller)  
**Field:** Additive manufacturing, computer vision, and cyber-physical system integration  
**Purpose:** Prepare, slice, control, and visually monitor fused deposition modeling (FDM) 3D prints from one Windows desktop application.

### Abstract

Smart AI Print Studio is a desktop application that brings several stages of an FDM 3D-printing workflow into one interface. A user can load a three-dimensional model, arrange it on a virtual build plate, select printing parameters, generate toolpaths with the bundled OrcaSlicer engine, inspect the resulting G-code, and send that code to a Marlin-compatible printer over USB. The application also reports printer telemetry and can analyze webcam images for visible print-failure patterns. Its camera inference runs locally through ONNX Runtime, while geometry and toolpath checks can flag selected pre-print concerns.

The engineering contribution is the integration of established methods—mesh processing, slicing, serial machine control, and image-based object detection—into a single supervisory workflow. The repository contains software and simulated workflow checks. Their scope is separate from an experimental study of real-world detection performance or material savings.

## 1. Background and problem

FDM printing involves more than sending a model to a machine. The model must be positioned within the printer’s build volume, converted into layer-by-layer paths, paired with suitable material and process settings, and transferred reliably to the printer. During printing, detachment, poor first-layer adhesion, extrusion problems, or other visible defects can waste filament and machine time.

These tasks are often split across a slicer, a printer-control interface, serial diagnostics, and a separate camera-monitoring tool. Smart AI Print Studio aims to make those stages available in one application so the user can prepare a job, inspect generated toolpaths, control the printer, and view camera-based alerts in a connected workflow.

## 2. Aim and objectives

The project aims to build a local desktop supervisory tool for Marlin-based FDM printers. Its objectives are to:

1. Import and arrange 3D-printable models using physical dimensions and printer build-volume settings.
2. Generate printable G-code using an established slicer engine and selected printer, filament, and process profiles.
3. Let the user inspect the generated layers and toolpaths before printing.
4. Provide printer connection, status, temperature, motion, and print-job controls through Marlin serial communication.
5. Run local camera inference to identify selected visible failure patterns and provide an alert or pause response.
6. Report selected geometry and deposition concerns with evidence, while preserving an “unknown” state when analysis cannot support a conclusion.

## 3. Scientific and engineering principles

### 3.1 Fused deposition modeling

FDM is an additive manufacturing process. A thermoplastic filament is driven into a heated nozzle, softened, and deposited as a narrow bead. Relative motion between the nozzle and build platform places the material along programmed paths, and successive layers form the object. This process is also commonly called fused filament fabrication (FFF). [Prusa: printer technologies](https://help.prusa3d.com/article/types-of-printers-and-their-differences_112464).

The process settings describe both the geometry of the deposited material and how the machine produces it. Smaller layers generally provide finer vertical detail but require more layers. As a simplified example, a 20 mm object printed with uniform 0.20 mm layers has approximately `20 / 0.20 = 100` layers; a different first layer or adaptive layers changes this calculation. Infill creates internal structure, walls define the shell, and supports provide temporary structure under selected regions. A brim extends the first-layer footprint around an object; it serves a different purpose from support material.

### 3.2 Mesh processing, slicing, and G-code

A model file such as STL or 3MF represents three-dimensional geometry. The slicer intersects this geometry with a sequence of horizontal planes. For each layer it calculates contours and paths for perimeters, infill, supports, and other features. It then writes machine instructions in G-code, including movement, extrusion, temperature, and fan commands.

Smart AI Print Studio uses the bundled OrcaSlicer command-line engine for actual slicing and project generation. The application presents the generated toolpaths for review and exports the generated output. Slicing settings are therefore part of the physical process definition: a change in layer height, support strategy, temperature, speed, or printer profile can change the resulting paths and print behavior. OrcaSlicer is an existing open-source G-code generator; this project integrates that engine. [OrcaSlicer source repository](https://github.com/OrcaSlicer/OrcaSlicer).

The current desktop package uses the official OrcaSlicer 2.5.2 runtime. It should not be described as a new slicing algorithm developed or trained by the project team. STL, OBJ, and 3MF model imports provide mesh geometry; importing a 3MF model does not imply complete restoration of another slicer's project settings or painting annotations.

### 3.3 Printer communication and control

The application communicates with Marlin firmware through a serial connection, usually over USB. The host sends G-code commands and tracks firmware responses. Numbered commands and checksums help detect transmission errors; acknowledgements and resend handling help the host determine whether commands were accepted. During a print, progress is tied to acknowledged commands, and completion waits for the firmware’s `M400` movement-completion acknowledgement.

The application exposes controls such as connection, homing, axis movement, temperature targets, fan speed, pause, resume, and cancellation. A real printer must be connected using its actual serial port and firmware baud rate. The simulator is a separate software mode and does not demonstrate physical printer operation. Marlin documents `M400` as waiting for planned moves to complete; an ordinary command acknowledgement alone does not prove that all physical motion has finished. [Marlin: Finish Moves](https://marlinfw.org/docs/gcode/M400.html).

### 3.4 Camera-based computer vision

The camera subsystem uses OpenCV to acquire frames and an Obico/YOLO-based ONNX model to perform local inference on the CPU. ONNX Runtime executes an already trained model; it is not the training process. [ONNX Runtime: Python inference](https://onnxruntime.ai/docs/get-started/with-python.html).

The shipped model takes a tensor of shape `[1, 3, 416, 416]`: one image, three color channels, and a 416 × 416 pixel input. The application resizes each camera image while preserving its proportions, adds padding (letterboxing), converts BGR to RGB, normalizes pixel values to the range 0–1, and rearranges the channels into the model's expected tensor layout. Detection boxes are transformed back into the original image coordinates. Non-maximum suppression removes redundant overlapping detections.

The bundled model is single-class and supplies learned detection of spaghetti-like extrusion. The application supplements it with rule-based OpenCV checks for nozzle blobs, first-layer peeling, and delamination. These secondary checks run when the single-class model has not produced an above-threshold spaghetti detection. The code can decode alternative multiclass model outputs, but this does not make the shipped model a trained four-class detector.

| Visual category | Meaning | Current detection method |
|---|---|---|
| Spaghetti | Loose, tangled strands deposited instead of the intended shape | Learned Obico ONNX detector |
| Nozzle blob | A compact accumulation of extruded material near the nozzle | Image morphology, contours, brightness, and geometric rules |
| First-layer peeling | A visible pattern interpreted as lifted or bunched first-layer strands | Edges and directional line-pattern rules |
| Delamination | A visible pattern interpreted as separation between printed layers | Gradient, wall-edge, and horizontal dark-line rules |

The secondary checks use image patterns to suggest categories. They do not directly measure adhesion or interlayer strength. Their dependence on image regions and thresholds makes camera placement and lighting particularly relevant.

The supervisor smooths successive raw scores with an exponential moving average:

`smoothed_score(t) = α × raw_score(t) + (1 − α) × smoothed_score(t − 1)`

The current default EMA factor is `α = 0.35`; the default score threshold is `0.55`, and the high-score counter limit is `3`. The counter increases above the threshold and decreases by one below it. It therefore accumulates repeated evidence rather than requiring three strictly uninterrupted detections. When the limit is reached, the supervisor requests a host-stream pause. This temporal rule is intended to reduce reactions to isolated image noise. These numbers are software settings, not measured accuracy values.

The normal camera path attempts to dispatch inference no more often than once every 0.5 seconds, subject to processing time. Camera frame rate and AI inference rate are different. This dispatch interval does not establish a measured detection-to-pause delay.

Displayed confidence and risk values are model or heuristic scores, including application-specific score transformations. They are not calibrated probabilities. When camera frames are missing, the stream displays a no-signal message and the current numeric risk resets to zero; that zero must be interpreted as unavailable visual evidence rather than proof of a healthy print.

### 3.5 Pre-print geometry and toolpath checks

The project includes explainable checks over mesh geometry and, where available, sliced deposition paths. These can identify selected conditions such as possible floating geometry, insufficient contact, or toolpath overlap concerns. Some footprint and overlap values are raster-based estimates. The analysis is bounded by input and computation limits and can return **Unknown** when the available evidence is incomplete or outside those limits.

These checks are decision-support evidence. They are not a guarantee that a model will print successfully, and a clean report does not prove that the printer, filament, environment, or machine calibration is suitable.

### 3.6 Thermal control and bed measurements

The application sends nozzle and bed temperature targets and displays measured temperatures returned by the printer. The printer firmware performs the actual heater regulation using its configured control system. The camera model does not measure temperature or replace the firmware's thermal controls.

For printers with compatible firmware and probing hardware, bed-mesh measurements describe variation in the bed surface. Firmware can use those measurements to compensate tool height during movement. The application can display reported mesh data and request calibration; software does not physically flatten a warped bed. [Marlin: Automatic Bed Leveling](https://marlinfw.org/docs/features/auto_bed_leveling.html).

## 4. System architecture

The application is organized into four cooperating parts:

- **Desktop interface:** React and TypeScript provide the user interface; Three.js displays models and generated toolpaths. PyWebView hosts the interface in a Windows desktop window.
- **Application backend:** Python and FastAPI provide local REST endpoints and WebSocket telemetry for printer state, slicing operations, camera status, settings, and files.
- **Slicing engine:** The bundled OrcaSlicer command-line runtime generates G-code and project files from the actual model geometry and selected settings.
- **Printer and vision services:** A Marlin serial communicator handles acknowledged printer commands. OpenCV and ONNX Runtime process camera frames locally.

This design keeps the main workflow on the user’s computer. The documented camera inference path does not require a cloud inference service, and the bundled slicer means that a separate OrcaSlicer installation is not required for the documented desktop workflow.

The desktop server binds to the local computer (`127.0.0.1`). The implemented workflow is best described as local cyber-physical supervision: software observes a physical printer and can influence its operation. Internet access, remote mobile control, and deployment on Raspberry Pi should be treated as additional work unless separately implemented and verified.

```mermaid
flowchart LR
    A[3D model and print settings] --> B[Prepare and geometry checks]
    B --> C[OrcaSlicer engine]
    C --> D[G-code and toolpath preview]
    D --> E[Marlin serial communicator]
    E --> F[Physical printer]
    F -->|Status and temperatures| G[Desktop interface]
    H[Camera images] --> I[ONNX detector and OpenCV rules]
    I --> J[Score smoothing and threshold logic]
    J --> G
    J -->|Pause request| E
```

### Hardware and operating requirements

| Item | Role |
|---|---|
| Windows computer running the packaged app | Hosts the interface, slicer, printer communication, and local inference |
| FDM printer with compatible Marlin firmware | Executes movement, extrusion, and temperature commands |
| Data-capable USB cable and appropriate driver | Provides the printer's serial connection |
| OpenCV-accessible webcam positioned toward the print | Supplies images when visual monitoring is used |
| Filament, suitable build surface, and printer power | Supports the physical printing process |

Selecting a printer preset does not certify physical compatibility with every model in the preset catalog. The actual firmware, dimensions, G-code flavor, and connection must be checked. No measured minimum RAM, GPU, camera accuracy, or universal hardware compatibility figure is established in this overview.

## 5. Main functions

- Import STL, OBJ, and 3MF model geometry and inspect dimensions in a 3D workspace.
- Move, rotate, scale, ground, arrange, and split supported objects.
- Configure build-plate dimensions, nozzle, filament, process settings, and supports.
- Slice the active plate or all populated plates.
- Review layer-based toolpaths, feature types such as walls and infill, and selected stability findings.
- Export G-code or a 3MF project.
- Connect to a Marlin printer over USB and view connection and serial diagnostics.
- Monitor temperatures, bed-mesh data, and printer state; use available movement, heater, fan, filament, and job controls where supported.
- View a camera stream with model detections and risk-smoothing status when a camera is available.

The interface does not implement every OrcaSlicer editing feature. Some advanced operations are explicitly disabled; the project documentation identifies examples such as cut, variable layer height, and support or seam painting.

## 6. How to use the application

1. **Start the desktop application.** Complete the first-run setup and select the appropriate printer configuration. Choose the simulator only when you intend to work without a physical printer.
2. **Connect a real printer if needed.** Use a data-capable USB cable, refresh the available serial ports, select the printer’s actual USB port, and choose the baud rate configured in its firmware. Wait for the firmware handshake to complete.
3. **Prepare a model.** Import an STL, OBJ, or 3MF model. Check the printer dimensions, model scale, orientation, placement, and required supports. Choose the intended filament and process profile. Existing text G-code files can also be imported for preview and the supported export/print workflow; they are already machine instructions.
4. **Run pre-print checks and slice.** Review any geometry or stability findings, then slice the active plate or all plates.
5. **Inspect the result.** Review the generated toolpaths and layers in Preview. Check that the selected preview plate matches the plate whose G-code you intend to export.
6. **Export or print.** Export the generated G-code or project for later use. To print through the application, ensure the printer is connected and idle and that the generated or uploaded file is appropriate for that machine.
7. **Monitor the job.** Follow printer telemetry, serial acknowledgements, and the camera view if available. Treat AI detections as prompts for human inspection. Pause, cancel, or use emergency stop only with an understanding of the printer and firmware response.

In the implemented pause behavior, the host stops supplying further job commands. Moves already accepted by firmware can continue, and this pause does not automatically park or lift the nozzle. Normal cancellation and `M112` emergency stop are separate actions. Marlin's emergency-command response also depends on firmware configuration and command reception. [Marlin: host interface and emergency parser](https://marlinfw.org/docs/features/host_interface.html).

## 7. Intended users and applications

The application is intended for students, educators, makers, and engineering teams who work with desktop FDM printers using Marlin firmware. It can support classroom demonstrations of additive manufacturing, model preparation, machine communication, computer vision, and the limits of automated monitoring. It may also help an operator keep preparation, printer control, diagnostics, and visual monitoring in one local workflow.

It is not a substitute for printer-specific operating instructions, machine calibration, material datasheets, or direct supervision of a physical print.

## 8. Evaluation and scientific validation

Software tests and verification scripts in the repository cover selected functions such as G-code generation and parsing, simulated serial exchanges, camera-model inference paths, interface workflows, and package startup. These checks provide evidence about software behavior under their test conditions. They do not establish successful operation across real printers or real printing environments.

A rigorous evaluation of the camera system should use labeled footage from complete print jobs. Training, validation, and test sets should be separated by print job and, where possible, by printer or camera setup. Splitting adjacent video frames across sets can make results look better than they generalize because neighboring frames are highly similar. A useful report should include per-class precision and recall, false alarms per operating hour, detection delay, inference speed, camera-unavailable time, and results across different machines, materials, lighting, and failure types. If automatic pausing is evaluated, the study should separately report whether the pause command reached the printer and whether it reduced damage or material loss.

For a research report, the following are proposed evaluation measures rather than completed results:

- **Precision = TP / (TP + FP):** how many reported detections were correct.
- **Recall = TP / (TP + FN):** how many labeled failures were detected.
- **F1 = 2 × precision × recall / (precision + recall):** a joint measure of precision and recall.
- **False alarms per hour:** unwanted alerts or pause requests during healthy printing.
- **Detection delay:** time from a labeled failure onset to detection or a pause request, with the chosen endpoint stated.
- **Practical outcome:** measured filament mass, wasted print time, and completion rate under a defined comparison protocol.

Here, TP, FP, and FN mean true positives, false positives, and false negatives. The report must define whether an observation is a matched bounding box, a video frame, or an entire failure event. A suitable research question is: “Under controlled camera and printer conditions, can local vision-assisted supervision reduce material or time lost after a visible failure, without an unacceptable false-pause rate?” The experiment would need a defined baseline and a safe, repeatable procedure.

No validated camera accuracy percentage, calibrated failure probability, or physical-print success rate is established by the project materials reviewed for this overview. Those figures should only be added after a documented experiment with an appropriate dataset and protocol.

## 9. Current limitations and safety considerations

- Visual inference can miss failures or produce false alarms; camera coverage and image quality matter.
- A detection confidence score is not the same as classification accuracy or a calibrated probability.
- Geometry and toolpath checks cover selected conditions and can return Unknown when evidence is insufficient.
- Printer behavior depends on firmware, wiring, machine calibration, material, and physical conditions that software tests cannot reproduce fully.
- Automated verification and simulator mode do not certify real-world heating, movement, extrusion, or print completion.
- Some advanced model-editing operations are not implemented in the current interface.
- The current supervisor includes automatic pause requests. Its internal halt flag does not establish that the communicator accepted a pause or that physical motion stopped. Printer state and command outcomes need to be checked separately.
- Emergency-stop and pause behavior depends on the printer firmware and current machine state. The operator remains responsible for safe setup and supervision.

## 10. Future development

Future work could include collecting a carefully labeled, diverse camera dataset; measuring detection performance across printers and materials; calibrating risk scores; improving camera-health reporting; expanding supported slicer editing operations; and validating printer control on a documented range of physical hardware. The existing automatic-pause path needs separate safety and performance evaluation, including print-job-scoped state, an explicit intervention policy, stale-evidence handling, and confirmation that a requested pause was accepted.

### Project implementation references

- `docs/orca-fork.md` — desktop application, OrcaSlicer integration, and current feature boundaries.
- `docs/usb-marlin.md` — printer connection, use workflow, serial behavior, and physical testing limits.
- `backend/ai/detector.py` and `backend/ai/supervisor.py` — image inference and temporal risk handling.
- `backend/comm/marlin_comm.py` — Marlin serial communication and print-job behavior.
- `backend/slicer/print_stability.py` — bounded geometry and deposition checks.
- `docs/superpowers/specs/2026-11-25-slicing-and-stability.md` — evidence limits and validation guidance.

The project-specific statements above were checked against these local implementation files. The linked external documentation explains the underlying technologies; it does not validate this project's performance.
