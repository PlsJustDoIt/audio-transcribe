import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import record from 'node-record-lpcm16';
import wav from 'wav';
import _VAD from 'node-vad';

const VAD = _VAD.default || _VAD;

// --- CONFIGURATION ---
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMP_DIR = path.join(__dirname, 'temp');
const PYTHON_SCRIPT = path.join(__dirname, 'whisperWorker.py');

// Détection OS / Python
const venvPath = path.join(__dirname, 'venv', 'bin', 'python');

if (!fs.existsSync(TEMP_DIR)) fs.mkdirSync(TEMP_DIR);

// --- GESTION ARGUMENTS CLI ---
const MODE = process.argv[2]; // 'live' ou 'record'
// On passe le reste des arguments à Python (ex: --model medium)

const pythonArgs = process.argv.slice(2); 
console.log(pythonArgs);

// --- UI STATE ---
const state = {
    isSpeaking: false,
    queueSize: 0
};

function updateUI(text = "") {
    if (MODE === 'record') return; // Pas d'UI complexe en mode record
    const icon = state.isSpeaking ? "🗣️" : "👂";
    const status = state.isSpeaking ? "Vocal détecté..." : "En attente...";
    const queue = state.queueSize > 0 ? `[Traitements: ${state.queueSize}]` : "";
    process.stdout.write(`\r\x1b[K${icon} ${status} ${queue} ${text}`);
}

// --- CLASS ENGINE ---
class WhisperEngine {
    constructor() {
        this.process = null;
        this.ready = false;
    }

    start() {
        return new Promise((resolve) => {
            // ON PASSE LES ARGUMENTS ICI
            const args = ['-u', PYTHON_SCRIPT, ...pythonArgs];
            console.log(`🔌 Lancement Python avec args: ${pythonArgs.join(' ') || 'défaut'}`);
            
            this.process = spawn(venvPath, args);
            
            this.process.stdout.on('data', (data) => {
                const lines = data.toString().split('\n');
                lines.forEach(line => {
                    if (!line.trim()) return;
                    try {
                        const msg = JSON.parse(line);
                        this.handleMessage(msg, resolve);
                    } catch (e) {}
                });
            });
        });
    }

    handleMessage(msg, resolve) {
        if (msg.status === 'ready') {
            console.log(`✅ ${msg.message}`);
            this.ready = true;
            resolve();
        } else if (msg.status === 'success') {
            if (MODE === 'live') {
                this.decrementQueue();
                if (msg.text.trim()) process.stdout.write(`\r\x1b[K💬 \x1b[36m${msg.text}\x1b[0m\n`);
                updateUI();
            } else {
                // Mode Record : On affiche juste le résultat final
                console.log(`\n\n📝 Transcription :\n\x1b[32m${msg.text}\x1b[0m\n`);
                process.exit(0);
            }
            if (msg.file && fs.existsSync(msg.file)) fs.unlinkSync(msg.file);
        } else if (msg.status === 'error') {
            if (MODE === 'live') this.decrementQueue();
            console.error(`⚠️ ${msg.message}`);
        }
    }

    transcribe(filePath) {
        if (!this.ready) return;
        if (MODE === 'live') {
            state.queueSize++;
            updateUI();
        }
        const payload = JSON.stringify({ action: 'transcribe', path: filePath });
        this.process.stdin.write(payload + '\n');
    }

    decrementQueue() {
        if (state.queueSize > 0) state.queueSize--;
    }
}

// --- MODE LIVE (VAD) ---
function startLiveMode(engine) {
    console.log("🎙️  MODE LIVE ACTIF (Ctrl+C pour quitter)");
    const vad = new VAD(VAD.Mode.AGGRESSIVE);
    let audioBuffer = [];
    let silenceStart = null;
    const STARTUP_TIME = Date.now();

    const micStream = record.record({
        sampleRate: 16000,
        channels: 1,
        recorder: 'rec',
        threshold: 0
    }).stream();

    micStream.on('data', async (chunk) => {
        if (Date.now() - STARTUP_TIME < 2000) return; // Warmup

        const res = await vad.processAudio(chunk, 16000);
        switch (res) {
            case VAD.Event.VOICE:
                state.isSpeaking = true;
                silenceStart = null;
                audioBuffer.push(chunk);
                updateUI();
                break;
            case VAD.Event.NOISE:
            case VAD.Event.SILENCE:
                if (state.isSpeaking) {
                    audioBuffer.push(chunk);
                    if (!silenceStart) silenceStart = Date.now();
                    if (Date.now() - silenceStart > 1000) saveAndSend();
                }
                break;
        }
    });

    function saveAndSend() {
        if (audioBuffer.length === 0) return;
        const buffer = Buffer.concat(audioBuffer);
        audioBuffer = [];
        state.isSpeaking = false;
        silenceStart = null;
        updateUI();

        if (buffer.length < 16000) return; // Ignore < 0.5s

        const filename = path.join(TEMP_DIR, `live_${Date.now()}.wav`);
        writeWavSync(filename, buffer);
        engine.transcribe(filename);
    }
}

// --- MODE RECORD (MANUEL) ---
function startManualMode(engine) {
    console.log("🎙️  MODE RECORD (Dictaphone).");
    console.log("🔴 Enregistrement... (Ctrl+C pour finir)");

    const filename = path.join(TEMP_DIR, 'manual_record.wav');
    
    // Configuration du Writer
    const writer = new wav.FileWriter(filename, {
        channels: 1,
        sampleRate: 16000,
        bitDepth: 16
    });

    // Configuration du Micro
    const mic = record.record({
        sampleRate: 16000,
        channels: 1,
        recorder: 'rec', // ou 'arecord' sur Linux/Raspberry
        threshold: 0
    });

    // On branche le micro sur le fichier
    mic.stream().pipe(writer);

    // GESTION PROPRE DE L'ARRÊT
    process.on('SIGINT', () => {
        console.log("\n💾 Arrêt de l'enregistrement demandé...");
        
        // 1. On coupe le micro
        mic.stop();
        
        // 2. IMPORTANT : On attend que le fichier soit officiellement FINI
        // (C'est ici que wav.FileWriter met à jour la taille du fichier dans le header)
        writer.on('finish', () => {
            console.log("✅ Fichier finalisé sur le disque.");
            console.log("🚀 Envoi à Whisper...");
            engine.transcribe(filename);
        });
        
        // Sécurité : Si jamais le stream ne se ferme pas, on force la fin
        // (Arrive parfois avec certains drivers audio)
        setTimeout(() => {
            writer.end(); 
        }, 500); 
    });
}

// --- UTILS ---
function writeWavSync(filepath, buffer) {
    const header = Buffer.alloc(44);
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + buffer.length, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(16000, 24);
    header.writeUInt32LE(32000, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36);
    header.writeUInt32LE(buffer.length, 40);
    fs.writeFileSync(filepath, Buffer.concat([header, buffer]));
}

// --- INIT ---
const engine = new WhisperEngine();
await engine.start();

if (MODE === 'record') {
    startManualMode(engine);
} else {
    startLiveMode(engine);
}