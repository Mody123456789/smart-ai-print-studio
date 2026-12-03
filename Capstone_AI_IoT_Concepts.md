# AI + IoT Capstone Concept Bank
### Central Unit for Gifted & Talented Students — Grade 12, 2026/2027
### Theme: Information Technology & AI Applications | Pathways: Industrial Base, Educational Environment, Medical Services

---

## How to read this document — and an honest scoping note

The original brief for this exercise asks for 40 raw concepts, a full 20-field write-up for *each*, then 12 "research-grade" concepts, 6 architecture concepts, 10 hybrids, plus a novelty map and judge-attack for every single one — each backed by real prior-art search. That is realistically a multi-week literature-review project, not something that can be done honestly in one pass without either (a) faking search evidence for dozens of ideas, or (b) producing shallow, unverified claims dressed up as research. I won't do either.

So here's what I actually did:

1. **40 raw concepts** — generated across all requested domains, each with a *quick* novelty read (no deep search per item, based on general domain knowledge — flagged as such).
2. **Real prior-art search** on the strongest, most competition-relevant candidates (manufacturing defect prediction, classroom attention/environment systems, wearable fall-risk prediction, assistive smart glasses). Findings below are grounded in actual papers/patents I retrieved today.
3. **6 fully-developed, research-grade finalists** (two per pathway — Industrial, Educational, Medical — matching your school's actual three pathways rather than the generic 40-domain list) with the full field template, research question/hypothesis, novelty map, and judge-attack.
4. Everything is built against your **actual competition constraints**: no Arduino, ESP32/Raspberry Pi/advanced controllers only, ≥80% documented AI accuracy, sensor calibration required, no chronic-disease projects, no hazards in the medical pathway.

If you want any of the other 34 raw ideas pushed to full research-grade depth with fresh searches, tell me which ones and I'll do that next — it's better to do six ideas honestly than forty superficially.

---

# PART A — 40 Raw Concepts (quick-scan, domain-diverse)

Novelty tags are a first-pass judgment call, not verified search — treat as a triage filter, not a verdict.

| # | Domain | Concept (one line) | Quick novelty read |
|---|--------|--------------------|--------------------|
| 1 | Manufacturing | Multi-sensor (vibration+acoustic+thermal) fusion predicting **defect onset before it happens** on a small CNC/conveyor line | Existing, but new angle at low-cost/portable scale ✅ *searched* |
| 2 | Manufacturing | Multi-objective AI trading off energy use vs. throughput vs. tool wear | Relatively uncommon combination ✅ *searched* |
| 3 | Manufacturing | Corrosion/fatigue remaining-useful-life predictor from acoustic emission + humidity history | Existing but new angle ✅ *searched* |
| 4 | Manufacturing | Robotic pick-and-place with AI-predicted grip-slip risk from force + vibration | Common in industrial robotics research |
| 5 | Manufacturing | AI-scheduled predictive changeover timing for shared machine lines | Common — standard predictive maintenance |
| 6 | Education | Conceptual-misunderstanding classifier (not right/wrong grading) from handwriting/keystroke dynamics | Existing but new angle ✅ *searched* |
| 7 | Education | Predictive (not reactive) classroom microclimate optimizer that forecasts engagement drop and pre-adjusts HVAC | Existing but new angle ✅ *searched* |
| 8 | Education | AI-based psychomotor/lab-skill assessment (solder joints, wiring) via vision + force sensing | Relatively uncommon combination ✅ *searched* |
| 9 | Education | Language-learning pronunciation coach with phoneme-level error prediction | Common — many commercial apps exist |
| 10 | Education | AI grading of open-ended homework with feedback | Explicitly common (pathway example) — needs a sharp new angle to count |
| 11 | Medical | Context-aware dynamic fall-risk (gait IMU + environment hazard map fusion) | Existing but new angle ✅ *searched* |
| 12 | Medical | AI smart glasses with personalized hazard-*change* memory (not raw object detection) | Heavily saturated — needs very sharp differentiation ⚠️ *searched* |
| 13 | Medical | Non-invasive posture-strain prediction for wheelchair users to reduce pressure injury risk | Existing, moderately explored |
| 14 | Medical | Voice-stress + micro-tremor fusion to flag acute medical distress (non-chronic) for emergency alert | Existing in isolated forms; fusion angle less common |
| 15 | Medical | AI-predicted obstacle-avoidance path planning for smart wheelchairs using LiDAR + depth camera | Common — many academic prototypes |
| 16 | Agriculture | Soil-microclimate + short-term forecast fusion predicting irrigation *disease risk* trade-off | Uncommon combination (second-order framing) |
| 17 | Agriculture | Multispectral camera + AI predicting nutrient deficiency before visible symptoms | Common in precision-ag research |
| 18 | Water | AI predicting pipe-network leak location from pressure-wave pattern fusion | Existing, moderately explored |
| 19 | Water | Greywater-reuse quality predictor using low-cost optical sensors + ML | Uncommon at low-cost/student scale |
| 20 | Energy | AI predicting building demand-response opportunity windows from occupancy + weather forecast | Common — smart-grid research area |
| 21 | Energy | Solar-panel soiling-loss predictor from dust-sensor + weather fusion, auto-scheduling cleaning | Relatively uncommon combination |
| 22 | Climate | Urban microclimate heat-island predictor combining low-cost sensor mesh + satellite data | Existing, active research area |
| 23 | Environment | AI-based noise-pollution source classification + predictive urban planning input | Common — acoustic ML is well explored |
| 24 | Environment | Illegal-dumping hotspot prediction from combined sensor + historical pattern data | Uncommon, some municipal pilots exist |
| 25 | Manufacturing | AI predicting bearing failure from current-signature analysis (motor current only, no vibration sensor) | Existing, moderately explored |
| 26 | Buildings | AI predicting structural vibration fatigue in footbridges/stairs from accelerometer mesh | Existing, niche research area |
| 27 | Buildings | Elevator/escalator predictive-maintenance from motor current + vibration fusion | Common — many commercial products |
| 28 | Transportation | AI predicting pothole formation risk (not just detection) from vibration + weather history | Uncommon — most projects only *detect* |
| 29 | Transportation | Predictive pedestrian-crossing risk scoring from camera + speed data fusion | Existing, moderately explored |
| 30 | Disaster prevention | AI predicting localized flash-flood risk from rainfall-intensity + soil-saturation sensor fusion | Existing, active research area |
| 31 | Disaster prevention | Structural-crack propagation prediction (not just detection) using vision + strain gauges | Uncommon combination |
| 32 | Waste | AI predicting bin-fill trajectory (not just current level) to optimize collection routing | Common — many "smart bin" projects (explicitly flagged to avoid) |
| 33 | Food systems | AI predicting food-spoilage countdown from gas-sensor drift + temperature history | Existing, moderately explored |
| 34 | Robotics | Swarm-robot task allocation predicted from real-time workload + failure-risk forecasting | Uncommon at student scale |
| 35 | Industrial safety | AI predicting worker fatigue-related accident risk from wearable IMU + heart-rate fusion | Existing, active research area — care needed re: health-data framing |
| 36 | Accessibility | AI captioning system predicting *which* background sounds are safety-relevant for deaf users | Uncommon — most captioning is generic |
| 37 | Infrastructure | AI predicting transformer overheating trajectory from load + ambient-temperature fusion | Existing, moderately explored |
| 38 | Education | AI-driven adaptive lab-equipment scheduling predicting bottlenecks from usage patterns | Common — resource-optimization is generic |
| 39 | Resource optimization | Multi-objective AI balancing 3D-printer speed vs. print-defect probability vs. material cost | Relatively uncommon combination |
| 40 | Other (Manufacturing/Education hybrid) | AI-based automated **practical exam** grading for robotics/electronics assembly stations | Uncommon combination ✅ *related search* |

### Concepts removed after a first novelty pass (Test A–D) and why

- **#9 pronunciation coach, #10 generic homework auto-grading, #17 multispectral nutrient deficiency, #20 demand-response scheduling, #23 noise classification, #27 elevator predictive maintenance, #32 smart bin fill prediction, #38 lab scheduling** — each maps closely to either your brief's own worked examples (so needs to clear a much higher bar) or to heavily commercialized/heavily published categories where the "innovation" would likely reduce to a different sensor, different microcontroller, or different UI (Test D failure). Not dead ideas — just not competition-differentiating without a much sharper reframe.
- **#4, #5, #15, #18, #22, #25, #26, #29, #30, #33, #35, #37** — technically sound, genuinely useful, but "common/heavily explored" in the literature with no obvious unique data-fusion or decision-loop twist identified in this pass. Kept in the bank as backups, not advanced to research-grade.

---

# PART B — Six Research-Grade Finalists (two per pathway)

Each finalist below is deliberately chosen because it (a) fits an allowed pathway, (b) survived the novelty test with real search evidence, (c) is buildable on ESP32/Raspberry Pi-class hardware within a student budget, (d) has a genuine predict→decide→act→measure→learn loop, and (e) avoids chronic-disease framing and medical hazards.

---

## FINALIST 1 — [Industrial] PreCog-QC: Predictive Micro-Defect Onset for Small-Scale Production Lines

**Real problem.** Small/medium production lines (and school-scale fabrication cells — 3D printers, mini-CNC, PCB assembly) catch defects *after* they occur, via post-process inspection. Scrap and rework happen because the process has already drifted before anyone notices.

**Why it matters.** Even a few percent defect rate compounds into major material/time waste; in resource-constrained settings (like a school workshop or a small factory), catching drift early is disproportionately valuable.

**Current solutions.** Vision-based post-inspection (common); single-sensor vibration/acoustic anomaly alarms with fixed thresholds (common).

**What existing research already does.** Multiple peer-reviewed studies (2018–2024) fuse cutting-force, vibration, and acoustic-emission signals with regression/CNN models to predict *surface quality* in industrial CNC and additive-manufacturing settings, some reaching 98%+ accuracy with thermal+acoustic+visual CNN fusion, including digital-twin-based spatial defect correction in laser-directed-energy-deposition. A 2025 Chinese patent filing describes attention-based multimodal fusion (vision+vibration+thermal) for feed-forward process control. This is an **active, fairly saturated industrial-research area** at high-end lab scale.

**Identified gap.** Nearly all of this work assumes expensive industrial-grade sensors and closed lab conditions. There's little published work on (a) a **low-cost (ESP32-class) portable version**, (b) explicit **onset-time prediction** ("defect probability in the next N parts") rather than post-hoc classification, and (c) a documented **predicted-vs-actual feedback loop** that retrains on its own error.

**Our proposed innovation.** A three-sensor (MEMS vibration + piezo acoustic + contactless IR thermal) module clipped onto a school 3D-printer/mini-CNC, predicting rolling defect-probability *before* the defect is visible, triggering an automatic pause/parameter correction, then comparing the predicted probability curve against ground-truth (camera-inspected) defects to close the loop.

**Data sources.** Vibration (MEMS accelerometer), acoustic emission (piezo/contact mic), surface temperature (IR sensor), machine process parameters (feed rate, RPM/print speed) logged in sync.

**Sensors.** MPU6050/ADXL345 accelerometer, piezo contact microphone, MLX90614 IR thermometer, ESP32.

**External datasets/APIs.** None required for training (self-collected); optionally augment with public open machining/AM signal datasets for pretraining.

**AI task.** Time-series binary/probabilistic classification (defect-onset probability) with a sliding window.

**Possible ML models.** 1D-CNN or LSTM on fused sensor windows; Random Forest baseline for comparison and explainability (feature importance).

**What the AI actually learns.** The signature pattern (spectral shift in vibration + acoustic energy + thermal drift) that *precedes* a defect by several seconds/parts, distinct from the signature that accompanies a defect once formed.

**Prediction.** Rolling probability that the next N parts/print layers will contain a defect.

**Decision.** If probability > learned threshold, pause and flag parameter correction (speed/feed/temperature) to the operator (or auto-adjust if within a safe pre-approved range).

**Physical action.** Machine pause/relay-triggered stop, LED/buzzer alert, optional servo-based parameter nudge.

**Feedback loop.** A downstream camera/vision check confirms actual defect occurrence; predicted-vs-actual comparison logged and used to retrain weekly.

**Experimental validation.** Deliberately induce process drift (e.g., misaligned nozzle, worn tool) across controlled trials; compare defect rate with system ON vs OFF.

**Key measurable metrics.** Defect-onset prediction accuracy/precision/recall (≥80% required), lead time (seconds/parts before defect becomes visible), scrap-rate reduction (%), false-alarm rate.

**Expected prototype.** ESP32 + 3-sensor module on a benchtop 3D printer or mini-CNC, dashboard on a Raspberry Pi/laptop showing live risk score and explainability chart.

**Estimated cost.** ~$120–180 (accelerometer, IR sensor, piezo mic, ESP32, mounting hardware).

**Technical difficulty.** High (sensor synchronization, real-time inference).

**Data-collection difficulty.** Medium — needs many controlled defect-induction runs.

**Novelty level.** Existing but with a meaningful new angle (low-cost, onset-prediction, closed feedback loop).

**Why this is NOT automation.** A fixed vibration threshold cannot distinguish "about to produce a defect" from "currently noisy but fine" — that separation only emerges from a learned multivariate time-series pattern.

**Main weakness.** Needs many labeled defect events to train well; small student-scale dataset risk of overfitting.

**How a judge might challenge it.** "Isn't multi-sensor fusion for defect detection already published extensively?"

**How we defend it.** Yes — at industrial/lab scale. Our contribution is a validated low-cost, portable, *onset-prediction* (not post-hoc classification) version with a documented closed predict→verify→retrain loop, which the cited literature does not report at this price point.

**Prior-art/search evidence.** García Plaza et al. 2018 (Sensors, DOI 10.3390/s18124381); Chen et al. 2023 (arXiv:2305.13596, multimodal CNN, 98.5% accuracy); Design Society 2023 (multisensor digital-twin AM defect correction); CN patent 121979133A (2026, attention-based multimodal feedforward control).

---

## FINALIST 2 — [Industrial] TradeOff-AI: Multi-Objective Energy–Throughput–Wear Optimizer

**Real problem.** Pushing a machine (motor, conveyor, pump, fan) faster to increase throughput increases energy draw *and* accelerates mechanical wear — but most shop-floor control just runs at a fixed setpoint, or optimizes one variable while ignoring the others.

**Why it matters.** This is a genuine second-order/multi-objective problem: optimizing throughput alone quietly shortens equipment life and raises energy bills; optimizing energy alone tanks output.

**Current solutions.** Single-objective predictive maintenance (vibration threshold → maintenance alert) or single-objective energy optimization — rarely both together, and rarely with wear treated as a *continuous predicted cost* rather than a binary "healthy/faulty" flag.

**What existing research/projects already do.** Predictive maintenance from vibration/current signature is common and well published; energy-optimization control is common; explicit **joint multi-objective optimization treating wear as a continuously predicted remaining-useful-life cost alongside throughput and energy** is comparatively rare in student/low-cost projects.

**Identified gap.** Existing systems optimize one variable while causing a problem in another (Section 12's exact pattern) — few close the loop by *learning the Pareto trade-off curve* and letting the operator/AI pick an operating point on it.

**Our proposed innovation.** A vibration+current+temperature-instrumented small motor/pump/fan rig where the AI (a) predicts remaining-useful-life degradation rate as a function of operating speed, (b) predicts energy cost as a function of speed, (c) computes a Pareto-optimal operating curve, and (d) recommends/sets an operating point given a target throughput, explaining the trade-off.

**Data sources.** Vibration, motor current (Hall-effect/ACS712), temperature, operating speed/duty cycle, cumulative runtime.

**Sensors.** ADXL345 accelerometer, ACS712 current sensor, DS18B20 temperature, ESP32, relay/PWM motor driver.

**External datasets/APIs.** None required; optionally NASA bearing-degradation open datasets for pretraining/validation.

**AI task.** Regression (RUL degradation rate, energy-per-unit-output) + constrained multi-objective optimization.

**Possible ML models.** Gradient-boosted regression trees for RUL and energy prediction; simple Pareto-front search (NSGA-II or grid search) over the predicted trade-off space.

**What the AI actually learns.** How vibration/current signatures at different speeds map to (a) energy draw and (b) degradation rate — a relationship that is nonlinear and not capturable by a fixed lookup table because it drifts as the machine ages.

**Prediction.** For any candidate operating speed: predicted energy cost, predicted incremental wear/RUL cost.

**Decision.** Select the operating point that meets a required throughput at minimum combined wear+energy cost (weighted by user-settable priority).

**Physical action.** PWM/relay adjustment of motor speed to the chosen operating point.

**Feedback loop.** Actual measured wear (via periodic vibration-signature baseline drift) and actual energy use compared against predictions; model retrained on the residual.

**Experimental validation.** Accelerated-wear test rig (e.g., deliberately unbalanced load) run at multiple fixed speeds vs. AI-selected adaptive speed; compare cumulative wear and energy at matched throughput.

**Key measurable metrics.** RUL prediction error (%), energy savings (%) at matched throughput vs. fixed-speed baseline, wear-rate reduction (%).

**Expected prototype.** Small DC motor/pump test rig, ESP32 controller, live dashboard showing the Pareto curve and the AI's chosen point with an explanation.

**Estimated cost.** ~$90–150.

**Technical difficulty.** High (multi-objective optimization + regression under noisy sensor data).

**Data-collection difficulty.** Medium — needs an accelerated-wear rig to generate enough degradation data in the available time.

**Novelty level.** Relatively uncommon combination (multi-objective, not single-metric).

**Why this is NOT automation.** A fixed-speed setpoint or a simple threshold cannot compute a continuously updating, nonlinear Pareto trade-off between three interacting variables as the machine ages.

**Main weakness.** Getting statistically meaningful wear data in a short competition timeline is hard — needs an accelerated-aging rig design.

**How a judge might challenge it.** "Why not just run at a moderate fixed speed and be done with it?"

**How we defend it.** Because the optimal trade-off point shifts as the machine wears and as throughput targets change — a fixed speed is optimal for exactly one condition and suboptimal everywhere else; we show this quantitatively with the Pareto curve.

**Prior-art/search evidence.** General predictive-maintenance literature is common (not cited in depth here since it's the well-established baseline this project is deliberately differentiated from); no directly matching multi-objective energy-wear-throughput system found in this pass — flagged as reasonably novel but **not exhaustively verified**; recommend one more targeted search before finalizing this claim.

---

## FINALIST 3 — [Educational] MisconceptionMap: Predicting *Why* a Student Got It Wrong

**Real problem.** Automated homework grading (explicitly listed in your brief as an example) checks whether an answer is right or wrong. It doesn't tell you *what the student misunderstood*, so feedback is generic ("incorrect, try again") instead of targeted.

**Why it matters.** Research on formative assessment consistently shows targeted, misconception-specific feedback improves learning far more than correctness-only feedback — but classifying *which* misconception a student holds from their work is a genuinely hard inference problem, not a lookup.

**Current solutions.** Right/wrong auto-graders (very common — explicitly flagged in your brief as a baseline example, not sufficient alone); rubric-based partial credit (common, rule-based).

**What existing projects/research already do.** Automated essay/homework grading systems are widespread and heavily commercialized (Gradescope-style tools, LLM-graded homework). Misconception-specific diagnosis exists in some intelligent-tutoring-system research (e.g., math ITS literature) but is much less common in low-cost student-built IoT/edge-AI projects, and is rarely paired with response-time/handwriting-dynamics signals from physical input devices.

**Identified gap.** Existing systems predict correctness; almost none close the loop by (a) classifying the *type* of error from behavioral signals (hesitation, erasures, response time, stroke pattern) captured by a physical device, (b) delivering a targeted micro-intervention, and (c) re-testing to measure whether the specific misconception was resolved.

**Our proposed innovation.** A digitizing pen-tablet/tracked worksheet station (pressure + stroke-timing sensors, or a resistive touch tablet) that captures how a student arrives at an answer (not just the final answer), classifies the likely misconception category using a trained model, and triggers a short targeted micro-lesson, then re-tests on a matched problem to measure resolution.

**Data sources.** Stroke/keystroke timing, pressure, pause locations, final answer, problem metadata, response time.

**Sensors.** Resistive touch/graphics-tablet input, or force-sensitive resistors under a worksheet grid; ESP32/Raspberry Pi for capture.

**External datasets/APIs.** Public open-source math/error datasets (e.g., ASSISTments) for pretraining the misconception taxonomy, fine-tuned on self-collected classroom data.

**AI task.** Multi-class classification (misconception category) from behavioral + answer features.

**Possible ML models.** Gradient-boosted trees or a small sequence model (LSTM) on stroke/timing sequences; SHAP for explainability of which behavioral features drove the classification.

**What the AI actually learns.** The behavioral fingerprint (where a student hesitates, what they erase, how long they pause) that correlates with specific reasoning errors — a pattern invisible to a simple correctness checker.

**Prediction.** Probability distribution over misconception categories for a given wrong answer.

**Decision.** Select and deliver the matching targeted micro-lesson/hint.

**Physical action.** Micro-lesson displayed on an OLED/screen station; optional printed targeted worksheet via connected printer.

**Feedback loop.** Re-test on a matched problem; compare pre/post accuracy on that specific misconception; retrain classifier on confirmed misconception labels (teacher-verified subset).

**Experimental validation.** A/B test: same class of errors, generic feedback vs. targeted feedback group, compare resolution rate on retest.

**Key measurable metrics.** Misconception classification accuracy (≥80% required), resolution rate improvement (%) vs. generic-feedback control, response-time reduction on retest.

**Expected prototype.** Desk-mounted digitizing tablet/worksheet station + small screen, connected to a Raspberry Pi running the classifier.

**Estimated cost.** ~$80–150 (graphics tablet or FSR array + Pi + small display).

**Technical difficulty.** Medium-high (behavioral feature engineering, sequence modeling).

**Data-collection difficulty.** Medium — needs teacher-labeled misconception categories for a training set.

**Novelty level.** Existing but with a meaningful new angle.

**Why this is NOT automation.** Correctness checking is a lookup; inferring *which* misconception produced a wrong answer from stroke/timing behavior requires learned pattern recognition with no fixed rule.

**Main weakness.** Requires teacher effort to label misconception categories for training data — a real bottleneck in the timeline.

**How a judge might challenge it.** "Isn't this just auto-grading with extra steps?"

**How we defend it.** No — we deliberately do not stop at correctness. The AI's whole job is diagnosing the *cause* of an error from behavioral signal, which a correctness-only grader structurally cannot do, and we prove the value with a measured resolution-rate improvement, not just a grading accuracy number.

**Prior-art/search evidence.** General smart-classroom/homework-grading landscape reviewed; no direct match found for stroke/timing-based misconception classification with a closed re-test loop at student-project scale — flagged as a promising but **not exhaustively verified** novelty claim; ITS/ASSISTments-style research is the closest related academic area and should be cited directly in your final report.

---

## FINALIST 4 — [Educational] ForeCast-Focus: Predictive (Not Reactive) Classroom Microclimate Control

**Real problem.** Classroom CO₂, temperature, noise, and light all affect attention, but current smart-classroom systems only *react* to current conditions or *correlate* environment with attention after the fact — they don't forecast an attention drop ahead of time and intervene before it happens.

**Why it matters.** Once CO₂ or thermal discomfort has already degraded attention, the class period's learning time is already lost; a system that intervenes 5–10 minutes ahead of a predicted decline can prevent the drop entirely.

**Current solutions.** Occupancy-based HVAC automation (common, threshold-based); indoor-air-quality dashboards (common); correlation studies linking environment to focus/exam scores (active academic area).

**What existing research already does.** Multiple studies (University of Belgrade IoT classroom study; a 2023 Singapore student HCI paper linking blink-rate to microclimate; a 2024–25 IEQ + AI-behavioral-observation study using Granger-causality analysis) establish *correlational and causal-lag* relationships between CO₂/humidity/light/noise and attention or behavioral volatility. This is a **fairly active, moderately saturated research area** — but it is almost entirely descriptive/correlational or *reactive* control (adjust after occupancy/CO₂ crosses a threshold).

**Identified gap.** None of the reviewed work forecasts an attention *decline trajectory* ahead of time from the environment's own trend and pre-emptively adjusts before the decline is measurable in student behavior, then validates whether the pre-emptive action actually prevented the predicted drop.

**Our proposed innovation.** A classroom sensor mesh (CO₂, temp, humidity, noise, light) feeding a time-series forecasting model that predicts the environment trajectory 5–10 minutes ahead, combined with a lightweight, privacy-conscious engagement proxy (aggregate motion/noise-level pattern — not individual face recognition), to predict an *impending* attention dip and trigger HVAC/lighting correction before it occurs; then measures whether the predicted dip was avoided.

**Data sources.** CO₂, temperature, humidity, noise (dB), ambient light, aggregate motion/audio-based engagement proxy, HVAC state, time-of-day/period metadata.

**Sensors.** MH-Z19 CO₂ sensor, DHT22, sound-level (microphone + envelope detector), light sensor (BH1750), PIR/motion array; ESP32 mesh feeding a Raspberry Pi hub.

**External datasets/APIs.** None required beyond self-collected data; optionally published IEQ datasets for pretraining the forecasting model.

**AI task.** Multi-step time-series forecasting (environment trajectory) + binary classification (predicted attention-dip risk).

**Possible ML models.** LSTM/Temporal Convolutional Network for forecasting; logistic regression or gradient boosting on forecasted features for dip-risk classification, with SHAP explainability.

**What the AI actually learns.** The lead-lag relationship between rising CO₂/noise/thermal trend and a subsequent drop in the aggregate engagement proxy — a temporal pattern, not a static threshold.

**Prediction.** Probability of an attention dip in the next 5–10 minutes, and which factor (CO₂, temp, noise, light) is the dominant driver.

**Decision.** Trigger ventilation/ fan/lighting adjustment *before* the dip, sized to the dominant driver.

**Physical action.** Relay-controlled fan/vent actuator, smart-lighting dimmer.

**Feedback loop.** Compare the engagement proxy's actual trajectory (with intervention) against the trajectory the model predicted *without* intervention (counterfactual, estimated from historical no-intervention periods); log prediction error for retraining.

**Experimental validation.** Alternate intervention-on and intervention-off class periods (matched for time of day/subject) over several weeks; compare measured engagement-proxy dips.

**Key measurable metrics.** Forecast accuracy of the dip event (≥80% required), lead time achieved (minutes), reduction in measured dip frequency/depth vs. no-intervention baseline.

**Expected prototype.** 4–6 wireless ESP32 sensor nodes + Raspberry Pi hub with live dashboard and explainability panel.

**Estimated cost.** ~$150–220 for a multi-node mesh.

**Technical difficulty.** High (multi-node synchronization, time-series forecasting, privacy-conscious engagement proxy).

**Data-collection difficulty.** Medium-high — needs weeks of real classroom data across varied conditions.

**Novelty level.** Existing but with a meaningful new angle (forecast + pre-emptive action + measured counterfactual, not correlation-only).

**Why this is NOT automation.** A CO₂ threshold alarm reacts to what has already happened; forecasting a future dip from a multivariate trend and choosing which variable to correct requires a learned temporal model.

**Main weakness.** The "engagement proxy" must be privacy-conscious (aggregate, not per-student face tracking) which limits its resolution and may weaken ground truth.

**How a judge might challenge it.** "Isn't classroom IEQ-and-attention correlation already published research?"

**How we defend it.** Yes, the correlation is established — that's our baseline, cited explicitly. Our contribution is turning a *correlational* finding into a *forecasting-and-pre-emptive-control* system with a measured before/after intervention outcome, which the cited studies do not attempt.

**Prior-art/search evidence.** Koh, Thangaraja & Lim 2023 (blink-rate/microclimate, AHFE Cognitive Computing & IoT); University of Belgrade classroom IoT study (EdSurge/2015 coverage); IEQ + AI behavioral-observation Granger-causality study (2024–25); UNSW smart-campus occupancy-prediction paper (different focus: room allocation, not attention forecasting).

---

## FINALIST 5 — [Medical, non-chronic, no hazard] ContextFall: Environment-Aware Dynamic Fall-Risk Scoring

**Real problem.** Wearable fall-risk prediction from gait alone is well established, but a person's *actual* momentary risk also depends on their environment (clutter, poor lighting, uneven flooring) — which gait-only systems ignore entirely.

**Why it matters.** The same person with the same gait has very different real fall risk in a clear, well-lit hallway versus a cluttered, dim room; ignoring context means either too many false alarms or missed real risk.

**Current solutions.** Reactive fall-detection (accelerometer threshold after a fall already happened — common, low value); gait-only prospective fall-risk classifiers (well-published, 80–90% accuracy using IMU + random forest/logistic regression on gait variability features).

**What existing research already does.** Multiple peer-reviewed studies (2021 Frontiers/Nature Sci Reports study, 171 older adults, 81.6% accuracy; a 2023 BMC Geriatrics logistic-regression study combining IMU with clinical scales; a 2025 narrative review of 12 IMU fall-prediction studies, 76–89% accuracy) establish that gait-derived IMU features can prospectively classify faller vs. non-faller with good accuracy. This is an **active, well-established research area** for the person-only signal.

**Identified gap.** None of the reviewed studies fuse the gait-based *personal* risk model with a *live environmental hazard score* (clutter density, lighting level, floor surface irregularity) to produce a context-dependent, moment-to-moment risk estimate — and none close the loop by logging near-misses/actual outcomes against both signals to see which one mattered.

**Our proposed innovation.** A belt/sternum-mounted IMU (replicating the published gait-risk feature set) fused with a small forward-facing depth/camera module that scores the immediate environment (obstacle density, lighting lux, estimated floor evenness) to produce a combined, real-time risk score; on high combined risk, the system gives a gentle vibration/audio caution cue (not a hazard — purely advisory) and logs the event; caregiver notification only on sustained high risk, never automatic emergency dispatch (kept well within "no hazards" constraint).

**Data sources.** IMU (accel+gyro) gait features, forward depth/camera clutter estimate, ambient light, historical near-miss log.

**Sensors.** MPU9250 IMU, small ToF/depth sensor (VL53L1X or a low-res depth camera), light sensor; ESP32 wearable unit + Raspberry Pi for vision processing.

**External datasets/APIs.** Public gait/fall datasets (e.g., published IMU fall-risk datasets) for gait-model pretraining; self-collected environment-hazard data.

**AI task.** Two-branch model: gait-risk classification (established feature set) + environment-hazard regression, fused into a combined risk score.

**Possible ML models.** Random Forest on gait features (matching literature baseline for direct comparison); lightweight CNN or classical CV (obstacle density, edge-irregularity) for the environment branch; a fusion layer (weighted or learned) combining both.

**What the AI actually learns.** How much the *same* gait-risk level should be up- or down-weighted given current environmental hazard — a context-dependent relationship a person-only model cannot represent.

**Prediction.** Combined moment-to-moment fall-risk probability.

**Decision.** Advisory caution cue at high combined risk; log event; caregiver notification only if sustained.

**Physical action.** Vibration motor + audio cue on the wearable (advisory only — explicitly not a physical hazard).

**Feedback loop.** User/caregiver logs near-misses and false alarms; compare cases where gait-only would have missed/over-alerted vs. the fused model; retrain fusion weights.

**Experimental validation.** Controlled obstacle-course walk-throughs at matched gait conditions but varied environment clutter/lighting; compare gait-only vs. fused-model risk scores against staged near-miss events.

**Key measurable metrics.** Fused-model accuracy vs. gait-only baseline accuracy (must show measurable improvement; both ≥80%), false-alarm rate reduction, lead time of caution cue before a staged near-miss.

**Expected prototype.** Belt-worn IMU + small ToF sensor unit, Raspberry Pi hub, dashboard replicating literature gait features for direct benchmarking.

**Estimated cost.** ~$130–200.

**Technical difficulty.** High (sensor fusion of very different modalities, on-device inference).

**Data-collection difficulty.** High — needs many controlled walk-throughs; ethical care needed even for staged, non-hazardous near-miss trials.

**Novelty level.** Existing but with a meaningful new angle (environment fusion + closed loop), building on a well-established gait-only baseline.

**Why this is NOT automation.** A fixed accelerometer-jerk threshold detects a fall *after* it happens; predicting *context-dependent* risk *before* it happens requires learning how environment modulates a person's gait-risk signature.

**Main weakness.** This is explicitly a **risk-scoring/advisory** tool, not a diagnostic or treatment device — must be framed and validated as such to respect "no chronic disease" and "no hazard" constraints; do not present it as a fall-prevention *guarantee*.

**How a judge might challenge it.** "Isn't gait-based fall prediction already a mature research field?"

**How we defend it.** Yes, and we cite that literature directly and use it as our person-only baseline for a head-to-head comparison. Our contribution and measured claim is specifically the *environment-fusion improvement over that baseline*, not the gait model itself.

**Prior-art/search evidence.** Speiser et al./PMC8545936 & Sci Reports 2021 (171 older adults, 81.6% accuracy, RF classifier); BMC Geriatrics 2023 (logistic regression + IMU + clinical scales, 163 participants); 2025 narrative review of 12 IMU studies (76–89.4% accuracy range).

---

## FINALIST 6 — [Medical, non-chronic, no hazard] SkillCheck: AI-Based Psychomotor Assessment for Electronics/Robotics Practicals (Education–Industrial crossover, listed under Educational pathway)

*(Included as the sixth finalist because it most directly answers your brief's own example: "a device that assists with programming in general and AI-based projects in particular" — while being clearly differentiated from generic homework grading.)*

**Real problem.** Hands-on skills (soldering, wiring, sensor assembly) in STEM/robotics labs are graded by a teacher's visual spot-check after the fact — latent defects (cold solder joints, marginal crimp connections) often aren't caught until the assembled device fails later, and students get no real-time formative feedback on *technique*.

**Why it matters.** Latent assembly defects are a real, measurable engineering-quality problem (this is literally the industrial quality-inspection problem, just applied to a learning context) — and this maps directly onto the manufacturing-QC gap identified in Finalist 1, giving your team a shared sensor/AI architecture across two pathway submissions if desired.

**Current solutions.** Teacher visual inspection (common, subjective, slow); post-hoc continuity testing (common, binary, doesn't catch marginal/latent defects).

**What existing research/projects already do.** Solder-joint defect classification via computer vision (X-ray or optical) is an established industrial-inspection research area; force/torque-sensor-based skill assessment exists in surgical-training and some manufacturing-training research. Applying this specifically as **real-time formative feedback during a student assembly task**, closing the loop with a re-attempt and measured skill improvement, is comparatively uncommon.

**Identified gap.** Existing solder-defect vision classifiers are inspection tools (pass/fail after the fact); they are not built as real-time coaching systems that predict a *marginal/at-risk* joint during formation (not just after) and give the student immediate corrective feedback, then measure skill improvement over repeated attempts.

**Our proposed innovation.** A bench-mounted camera + micro-force sensor (on the iron/wire) observing a student's solder joint or crimp connection formation in real time, predicting probability of a latent defect (cold joint, insufficient wetting, misalignment) *as it forms*, giving immediate corrective audio/visual cue, and logging the student's defect-probability trend across a semester as a skill-progress metric.

**Data sources.** Optical images of joint formation (multiple angles/frames), iron-tip temperature, contact force/dwell time, joint outcome (verified by continuity + optical post-check).

**Sensors.** ESP32-CAM, thermocouple on iron tip, force-sensitive resistor at the work-holding jig.

**External datasets/APIs.** Public solder-joint-defect image datasets for pretraining; fine-tuned on self-collected classroom images.

**AI task.** Real-time image + process-parameter classification (defect-probability during formation, not just post-hoc).

**Possible ML models.** Lightweight CNN (MobileNet-class, edge-deployable) fused with a simple time-series model on temperature/force/dwell-time.

**What the AI actually learns.** The visual + thermal + dwell-time signature that precedes a marginal joint, versus one that looks similar mid-formation but resolves into a good joint — a distinction a simple continuity test (post-hoc, binary) cannot make in real time.

**Prediction.** Defect-probability of the joint currently being formed, updated frame-by-frame.

**Decision.** If probability exceeds a learned threshold mid-formation, issue an immediate corrective cue (e.g., "increase dwell time," "reheat").

**Physical action.** LED/audio coaching cue at the workstation.

**Feedback loop.** Post-check (continuity + optical) confirms actual joint quality; compare to the live prediction; log per-student defect-probability trend over repeated attempts as a learning-progress curve; retrain model on confirmed outcomes.

**Experimental validation.** Compare defect rate and time-to-competency for students using live AI coaching vs. a control group using only teacher feedback, on a matched set of practical tasks.

**Key measurable metrics.** Real-time defect-prediction accuracy (≥80% required), reduction in confirmed defect rate vs. control group, measured skill-improvement slope across attempts.

**Expected prototype.** Bench jig with ESP32-CAM + thermocouple + FSR, small screen for live coaching feedback.

**Estimated cost.** ~$70–120.

**Technical difficulty.** Medium-high (real-time edge vision inference).

**Data-collection difficulty.** Medium — many practice joints needed, but easy to generate in a lab setting.

**Novelty level.** Uncommon combination (real-time coaching during formation + measured skill-progress loop, vs. post-hoc inspection).

**Why this is NOT automation.** A continuity tester is a fixed pass/fail rule applied *after* the joint is done; predicting *mid-formation* defect risk from a fused visual/thermal/force time series, before the outcome is fixed, is a genuine inference problem.

**Main weakness.** Needs a large labeled set of joint-formation video across many defect types to generalize well.

**How a judge might challenge it.** "Solder-defect classification already exists in industry — what's new here?"

**How we defend it.** Industrial systems classify a *finished* joint (X-ray/optical, pass/fail after the fact). We predict defect risk *while the joint is still being formed*, as real-time coaching, and we measure the actual educational effect (skill-improvement curve), which is a different problem and a different validation target than industrial inspection.

**Prior-art/search evidence.** General solder-joint-defect computer-vision literature is well established (industrial inspection framing) — used here as the baseline/contrast, not as a direct match; **no directly matching real-time mid-formation coaching system with a measured student skill-progress loop was found in this pass**, but this claim would benefit from one more dedicated search before finalizing your written proposal.

---

# PART C — Novelty Map (finalists)

| Finalist | Existing work | Existing limitation | Our modification | Why it matters | Proof experiment |
|---|---|---|---|---|---|
| PreCog-QC | Industrial multi-sensor defect classification (98%+ acc., lab-grade hardware) | Expensive sensors, post-hoc classification, no onset-lead-time claim | Low-cost ESP32 sensors, onset-*probability* prediction with lead time, closed predict-vs-actual loop | Makes predictive QC accessible at student/small-shop scale, adds a genuinely new prediction target (lead time) | Induced-drift trials, ON vs OFF defect-rate comparison |
| TradeOff-AI | Single-objective predictive maintenance / single-objective energy optimization | Optimizes one variable, ignores the induced cost on the other two | Joint 3-objective Pareto optimization (energy, throughput, wear) | Directly instantiates the "second-order problem" the brief asks for | Accelerated-wear rig, fixed-speed vs. AI-adaptive-speed comparison |
| MisconceptionMap | Correctness-only auto-grading, ITS misconception research (lab/software-only) | No physical-device behavioral capture; correctness ≠ diagnosis | Stroke/timing-based misconception classification from a physical input device + re-test loop | Turns "right/wrong" into "why wrong" with a measured learning-outcome effect | A/B generic vs. targeted feedback, retest resolution rate |
| ForeCast-Focus | Correlational IEQ-attention studies, reactive HVAC control | Descriptive only, or reacts after the fact | Multi-step forecasting of attention dip + pre-emptive control + counterfactual measurement | Converts a correlation into a testable causal intervention | Intervention-on vs. off matched class periods |
| ContextFall | Gait-only IMU fall-risk classifiers (76–90% acc.) | Ignores environment; static per-person risk | Fuses gait risk with live environment-hazard score | Real risk is context-dependent, not just person-dependent | Obstacle-course trials, fused vs. gait-only comparison |
| SkillCheck | Post-hoc solder-defect vision inspection (industrial) | Judges a finished joint, no real-time coaching | Mid-formation defect-probability + live coaching + skill-progress log | Prevents the defect instead of just detecting it, and measures learning | AI-coached vs. teacher-only group, defect-rate & competency-time comparison |

---

# PART D — Judge Attack (applies across all six finalists; specifics noted where they differ)

**1. "Isn't this already done?"**
Partially — each finalist builds on a real, cited research base (see Prior-art sections). What's new is stated precisely as a specific, testable delta (onset-lead-time; multi-objective trade-off; misconception diagnosis; forecast+pre-emption; environment fusion; mid-formation coaching), never as "nobody's ever built anything like this."

**2. "Why does this need AI?"**
Every finalist's decision variable is a *learned, nonlinear, multivariate relationship* (defect-onset signature; wear/energy/throughput trade-off surface; stroke-timing-to-misconception mapping; environment-trend-to-attention-dip lag; gait-times-environment risk; joint-formation-to-outcome trajectory) that cannot be captured by a fixed threshold or lookup table — see each "Why this is NOT automation" section.

**3. "Where is your training data?"**
Self-collected via controlled experiments (induced defects, accelerated wear, labeled misconceptions, logged classroom periods, staged walk-throughs, practice joints), supplemented by cited public datasets for pretraining where noted. This must be documented in your logbook per the exhibition requirement.

**4. "How do you know the model is correct?"**
Held-out test sets, reported accuracy/precision/recall against the ≥80% requirement, and — critically — a *behavioral* validation (does the predicted intervention actually change the measured outcome versus a no-intervention/baseline control), not just offline accuracy.

**5. "What happens when the prediction is wrong?"**
Each system logs false positives/negatives and retrains; each physical action is chosen to be low-consequence when wrong (pause-and-flag, advisory cue, coaching hint — never an irreversible or hazardous action), consistent with the "no hazards" constraint.

**6. "What is actually new?"**
Stated per finalist in the novelty map — never "we used AI" alone; always a specific prediction target or data-fusion or feedback-loop element absent from the cited baseline work.

**7. "Why can't a simple threshold do this?"**
Answered per finalist in "Why this is NOT automation" — in each case the decision depends on a *pattern across multiple correlated signals over time*, not a single variable crossing a fixed value.

**8. "How will you validate the system?"**
Controlled A/B or ON/OFF comparison experiments described in "Experimental validation," with pre-registered metrics in "Key measurable metrics."

**9. "What is the scientific contribution?"**
A specific, falsifiable research question per finalist (see Part E) that a baseline (cited prior work) genuinely cannot answer as currently published.

**10. "Can this actually be built by high-school students?"**
Yes — all finalists use ESP32/Raspberry Pi-class hardware (no Arduino, per your constraint), budget under ~$220, and classical/lightweight ML (Random Forest, gradient boosting, small CNN/LSTM) trainable on a laptop, not industrial compute.

---

# PART E — Research Questions & Hypotheses (finalists)

| Finalist | Research question | Hypothesis | Baseline |
|---|---|---|---|
| PreCog-QC | Can fused vibration+acoustic+thermal signals predict defect onset with measurable lead time on low-cost hardware, better than a fixed single-sensor threshold? | A learned multivariate model will detect the defect-precursor pattern with ≥X seconds/parts of lead time and ≥80% precision, vs. near-zero lead time for a threshold alarm | Fixed vibration-amplitude threshold alarm |
| TradeOff-AI | Does a learned multi-objective optimizer reduce combined energy+wear cost at matched throughput, compared to any single fixed operating speed? | The AI-selected adaptive operating point will show lower cumulative wear and/or energy at equal throughput than the best fixed-speed baseline | Best-performing fixed operating speed (tested individually) |
| MisconceptionMap | Does classifying the specific misconception behind a wrong answer (from behavioral input signals) and delivering targeted feedback improve retest resolution rate versus generic feedback? | Targeted-feedback group will show a significantly higher resolution rate on matched retest items than the generic-feedback group | Generic "incorrect, try again" feedback |
| ForeCast-Focus | Can forecasting classroom environment trajectory and pre-emptively adjusting conditions reduce the frequency/depth of attention-proxy dips, versus reactive threshold-based control? | Pre-emptive intervention will reduce measured dip frequency/depth compared to matched no-intervention periods | Reactive CO₂/temperature threshold control (or no control) |
| ContextFall | Does fusing gait-derived fall-risk with a live environment-hazard score improve risk discrimination over a gait-only model? | The fused model will show improved sensitivity/specificity (or reduced false-alarm rate at matched sensitivity) versus the gait-only baseline in matched-gait, varied-environment trials | Published gait-only IMU fall-risk classifier (replicated) |
| SkillCheck | Can real-time, mid-formation defect-probability coaching reduce confirmed joint-defect rate and shorten time-to-competency versus post-hoc-only feedback? | The AI-coached group will show a lower defect rate and faster competency-time slope across repeated attempts than the teacher-only control group | Teacher visual feedback only, post-hoc |

---

# What I'd recommend doing next

1. **Pick one finalist per pathway you're actually submitting** (you likely only need one project, not six) based on your team's hardware access and timeline — ContextFall and SkillCheck are the most defensible on pure novelty grounds since their baselines are extremely well-documented and their deltas are narrow and testable; PreCog-QC and ForeCast-Focus need the most sensor-synchronization engineering; MisconceptionMap and TradeOff-AI need the most data-collection lead time.
2. **Run one more dedicated prior-art search** on whichever you pick, specifically for the exact novelty claim (I flagged which finalists still need this — TradeOff-AI and SkillCheck).
3. Tell me if you want the remaining 34 raw concepts developed to this same depth, or want me to draft the actual experimental protocol / data-collection plan / sensor-calibration procedure for whichever finalist you choose — that's the next concrete document your rubric requires anyway.
