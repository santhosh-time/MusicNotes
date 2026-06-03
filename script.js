const startButton = document.getElementById("startButton");
const stopButton = document.getElementById("stopButton");
const clearButton = document.getElementById("clearButton");
const applyMapButton = document.getElementById("applyMapButton");
const micStatus = document.getElementById("micStatus");
const inputLevelValue = document.getElementById("inputLevelValue");
const frequencyValue = document.getElementById("frequencyValue");
const noteValue = document.getElementById("noteValue");
const centsValue = document.getElementById("centsValue");
const guitarValue = document.getElementById("guitarValue");
const alternativesValue = document.getElementById("alternativesValue");
const melodyOutput = document.getElementById("melodyOutput");
const frequencyMapInput = document.getElementById("frequencyMapInput");
const referenceOctaveInput = document.getElementById("referenceOctaveInput");
const mapStatus = document.getElementById("mapStatus");
const stableDurationInput = document.getElementById("stableDurationInput");
const diagnosticText = document.getElementById("diagnosticText");

const STANDARD_TUNING = [
  { stringName: "1st string", note: "E", octave: 4 },
  { stringName: "2nd string", note: "B", octave: 3 },
  { stringName: "3rd string", note: "G", octave: 3 },
  { stringName: "4th string", note: "D", octave: 3 },
  { stringName: "5th string", note: "A", octave: 2 },
  { stringName: "6th string", note: "E", octave: 2 },
];

const state = {
  audioContext: null,
  analyser: null,
  source: null,
  stream: null,
  buffer: null,
  rafId: 0,
  baseMap: [],
  fullMap: [],
  melody: [],
  lastCandidate: null,
  candidateSince: 0,
  lastCommittedKey: "",
  lastCommittedAt: 0,
};

applyFrequencyMap();
renderMelody();
updateEnvironmentHint();

startButton.addEventListener("click", startListening);
stopButton.addEventListener("click", stopListening);
clearButton.addEventListener("click", clearMelody);
applyMapButton.addEventListener("click", applyFrequencyMap);

async function startListening() {
  try {
    if (!state.fullMap.length) {
      applyFrequencyMap();
    }

    state.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    state.audioContext = new (window.AudioContext || window.webkitAudioContext)();
    state.analyser = state.audioContext.createAnalyser();
    state.analyser.fftSize = 2048;
    state.buffer = new Float32Array(state.analyser.fftSize);
    state.source = state.audioContext.createMediaStreamSource(state.stream);
    state.source.connect(state.analyser);

    startButton.disabled = true;
    stopButton.disabled = false;
    micStatus.textContent = "Listening";
    diagnosticText.textContent = "Listening now. Hum one steady note clearly and watch the Input Level first.";
    detectPitch();
  } catch (error) {
    micStatus.textContent = "Microphone blocked";
    mapStatus.textContent = `Microphone error: ${error.message}`;
    diagnosticText.textContent = "The browser could not start the microphone. Run the app on localhost and allow mic access.";
  }
}

function stopListening() {
  cancelAnimationFrame(state.rafId);

  if (state.stream) {
    for (const track of state.stream.getTracks()) {
      track.stop();
    }
  }

  if (state.audioContext) {
    state.audioContext.close();
  }

  state.audioContext = null;
  state.analyser = null;
  state.source = null;
  state.stream = null;
  state.buffer = null;
  state.lastCandidate = null;
  state.candidateSince = 0;

  startButton.disabled = false;
  stopButton.disabled = true;
  micStatus.textContent = "Stopped";
  inputLevelValue.textContent = "0%";
}

function clearMelody() {
  state.melody = [];
  state.lastCommittedKey = "";
  state.lastCommittedAt = 0;
  renderMelody();
}

function applyFrequencyMap() {
  try {
    const referenceOctave = Number(referenceOctaveInput.value);
    const rows = frequencyMapInput.value
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

    const parsed = rows.map((row) => {
      const [rawNote, rawFreq] = row.split("=");
      const note = normalizeNoteName(rawNote?.trim());
      const frequency = Number(rawFreq?.trim());

      if (!note || Number.isNaN(frequency) || frequency <= 0) {
        throw new Error(`Invalid row: "${row}"`);
      }

      return { note, frequency, octave: referenceOctave };
    });

    if (parsed.length < 12) {
      throw new Error("Please enter all 12 notes from C to B for one octave.");
    }

    state.baseMap = parsed;
    state.fullMap = buildFullMap(parsed, referenceOctave);
    mapStatus.textContent = `Applied ${parsed.length} note references for octave ${referenceOctave}.`;
  } catch (error) {
    mapStatus.textContent = error.message;
  }
}

function buildFullMap(baseMap, referenceOctave) {
  const expanded = [];

  for (let octave = 0; octave <= 8; octave += 1) {
    const octaveShift = octave - referenceOctave;
    const multiplier = 2 ** octaveShift;

    for (const noteEntry of baseMap) {
      const frequency = noteEntry.frequency * multiplier;
      if (frequency >= 16 && frequency <= 7903) {
        expanded.push({
          note: noteEntry.note,
          octave,
          frequency,
          key: `${noteEntry.note}${octave}`,
        });
      }
    }
  }

  return expanded.sort((left, right) => left.frequency - right.frequency);
}

function detectPitch() {
  if (!state.analyser || !state.buffer) {
    return;
  }

  state.analyser.getFloatTimeDomainData(state.buffer);
  const inputLevel = calculateInputLevel(state.buffer);
  inputLevelValue.textContent = `${Math.round(inputLevel * 100)}%`;
  const pitch = autoCorrelate(state.buffer, state.audioContext.sampleRate);

  if (pitch === -1) {
    updateLiveDisplay(null);
    state.lastCandidate = null;
    state.candidateSince = 0;
    if (inputLevel < 0.02) {
      diagnosticText.textContent = "Very little audio is reaching the app. Check mic permission and hum closer to the microphone.";
    } else {
      diagnosticText.textContent = "Audio is reaching the app, but the note is not steady enough yet. Hold one note a little longer.";
    }
  } else {
    const noteMatch = findClosestNote(pitch);
    updateLiveDisplay(noteMatch);
    trackStableNote(noteMatch);
    diagnosticText.textContent = `Pitch detected. Closest note is ${noteMatch.note}${noteMatch.octave}. Keep it steady to save it in the melody list.`;
  }

  state.rafId = requestAnimationFrame(detectPitch);
}

function updateLiveDisplay(noteMatch) {
  if (!noteMatch) {
    frequencyValue.textContent = "-- Hz";
    noteValue.textContent = "--";
    centsValue.textContent = "-- cents";
    guitarValue.textContent = "String --, fret --";
    alternativesValue.textContent = "--";
    return;
  }

  frequencyValue.textContent = `${noteMatch.detectedFrequency.toFixed(2)} Hz`;
  noteValue.textContent = `${noteMatch.note}${noteMatch.octave}`;
  centsValue.textContent = `${noteMatch.cents >= 0 ? "+" : ""}${noteMatch.cents.toFixed(1)} cents`;

  const positions = findGuitarPositions(noteMatch.note, noteMatch.octave);
  if (positions.length) {
    guitarValue.textContent = `${positions[0].stringName}, fret ${positions[0].fret}`;
    alternativesValue.textContent = positions
      .slice(1, 4)
      .map((position) => `${position.stringName}: fret ${position.fret}`)
      .join(" | ") || "No alternatives in first 15 frets";
  } else {
    guitarValue.textContent = "Out of standard guitar range";
    alternativesValue.textContent = "--";
  }
}

function trackStableNote(noteMatch) {
  const now = performance.now();
  const stableDuration = Number(stableDurationInput.value) || 280;

  if (!state.lastCandidate || state.lastCandidate.key !== noteMatch.key) {
    state.lastCandidate = noteMatch;
    state.candidateSince = now;
    return;
  }

  const stableFor = now - state.candidateSince;
  const alreadyCommitted = state.lastCommittedKey === noteMatch.key && now - state.lastCommittedAt < stableDuration;

  if (stableFor >= stableDuration && !alreadyCommitted) {
    const positions = findGuitarPositions(noteMatch.note, noteMatch.octave);

    state.melody.push({
      key: noteMatch.key,
      label: `${noteMatch.note}${noteMatch.octave}`,
      frequency: noteMatch.detectedFrequency,
      guitar: positions[0] ? `${positions[0].stringName}, fret ${positions[0].fret}` : "No close fret found",
    });

    state.lastCommittedKey = noteMatch.key;
    state.lastCommittedAt = now;
    renderMelody();
  }
}

function renderMelody() {
  if (!state.melody.length) {
    melodyOutput.className = "melody-output empty";
    melodyOutput.textContent = "No melody captured yet.";
    return;
  }

  melodyOutput.className = "melody-output";
  melodyOutput.innerHTML = state.melody
    .map((entry, index) => `
      <article class="melody-chip">
        <strong>${index + 1}. ${entry.label}</strong>
        <span>${entry.frequency.toFixed(2)} Hz</span>
        <span>${entry.guitar}</span>
      </article>
    `)
    .join("");
}

function updateEnvironmentHint() {
  const isLocalhost = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
  const isFile = window.location.protocol === "file:";

  if (isFile) {
    diagnosticText.textContent = "This app is running as a local file. For microphone access, start run_web_app.bat and open http://localhost:8000.";
    return;
  }

  if (!isLocalhost) {
    diagnosticText.textContent = "For the most reliable microphone access, run this app from localhost.";
  }
}

function calculateInputLevel(buffer) {
  let sum = 0;

  for (let i = 0; i < buffer.length; i += 1) {
    sum += buffer[i] * buffer[i];
  }

  return Math.min(Math.sqrt(sum / buffer.length) * 8, 1);
}

function findClosestNote(frequency) {
  let bestMatch = null;

  for (const candidate of state.fullMap) {
    const distance = Math.abs(candidate.frequency - frequency);
    if (!bestMatch || distance < bestMatch.distance) {
      bestMatch = { ...candidate, distance };
    }
  }

  if (!bestMatch) {
    return null;
  }

  const cents = 1200 * Math.log2(frequency / bestMatch.frequency);
  return {
    ...bestMatch,
    detectedFrequency: frequency,
    cents,
  };
}

function findGuitarPositions(note, octave) {
  const targetMidi = noteToMidi(note, octave);
  if (targetMidi === null) {
    return [];
  }

  const positions = [];

  for (const stringInfo of STANDARD_TUNING) {
    const openMidi = noteToMidi(stringInfo.note, stringInfo.octave);
    const fret = targetMidi - openMidi;

    if (fret >= 0 && fret <= 15) {
      positions.push({
        stringName: stringInfo.stringName,
        fret,
      });
    }
  }

  return positions.sort((left, right) => left.fret - right.fret);
}

function noteToMidi(note, octave) {
  const noteNames = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const semitoneIndex = noteNames.indexOf(normalizeNoteName(note));
  if (semitoneIndex === -1) {
    return null;
  }

  return (octave + 1) * 12 + semitoneIndex;
}

function normalizeNoteName(note) {
  const cleaned = (note || "").trim().toUpperCase();
  const enharmonicMap = {
    DB: "C#",
    EB: "D#",
    FB: "E",
    GB: "F#",
    AB: "G#",
    BB: "A#",
    CB: "B",
    "E#": "F",
    "B#": "C",
  };

  return enharmonicMap[cleaned] || cleaned;
}

function autoCorrelate(buffer, sampleRate) {
  let rms = 0;

  for (let i = 0; i < buffer.length; i += 1) {
    rms += buffer[i] * buffer[i];
  }

  rms = Math.sqrt(rms / buffer.length);
  if (rms < 0.01) {
    return -1;
  }

  const correlations = new Array(buffer.length).fill(0);

  for (let lag = 0; lag < buffer.length; lag += 1) {
    let sum = 0;
    for (let i = 0; i < buffer.length - lag; i += 1) {
      const difference = buffer[i] - buffer[i + lag];
      sum += difference * difference;
    }
    correlations[lag] = 1 - sum / (buffer.length - lag);
  }

  let bestLag = -1;
  let bestCorrelation = -1;
  let seenDip = false;

  for (let lag = 1; lag < correlations.length; lag += 1) {
    const correlation = correlations[lag];

    if (correlation < 0.9) {
      seenDip = true;
    }

    if (seenDip && correlation > bestCorrelation) {
      bestCorrelation = correlation;
      bestLag = lag;
    }
  }

  if (bestLag === -1 || bestCorrelation < 0.9) {
    return -1;
  }

  const previous = correlations[bestLag - 1] ?? correlations[bestLag];
  const current = correlations[bestLag];
  const next = correlations[bestLag + 1] ?? correlations[bestLag];
  const denominator = 2 * (2 * current - previous - next);

  if (denominator === 0) {
    return sampleRate / bestLag;
  }

  const shift = (next - previous) / denominator;

  return sampleRate / (bestLag + shift);
}
