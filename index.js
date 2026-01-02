import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline'; // Pour écouter les touches clavier
import record from 'node-record-lpcm16';
import wav from 'wav';
import _VAD from 'node-vad';
import { exit } from 'node:process';

const VAD = _VAD;

// --- CONFIGURATION ---
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMP_DIR = path.join(__dirname, 'temp');
const PYTHON_SCRIPT = path.join(__dirname, 'whisperWorker.py');

// Détection OS / Python
const venvPath = path.join(__dirname, 'venv', 'bin', 'python');

if (!fs.existsSync(TEMP_DIR)) fs.mkdirSync(TEMP_DIR);

// --- ANALYSE DES ARGUMENTS ---
// Récupère le mode (ex: 'transcribe', 'record', 'live')
const argMode = process.argv[2];

// Modes valides
const VALID_MODES = ['transcribe', 'record', 'live'];

// Détermine le mode avec validation
let MODE = 'live';
/**
 * @type {string|null}
 */
let INPUT_FILE = null;

if (!VALID_MODES.includes(argMode)) {
    console.error(`❌ Mode inconnu: '${argMode}'.`);
    console.error(`   Modes disponibles: ${VALID_MODES.join(', ')}`);
    console.error(`   Exemples:`);
    console.error(`     node index.js live`);
    console.error(`     node index.js record`);
    console.error(`     node index.js transcribe monfichier.mp3`);
    process.exit(1);
} else if (argMode === 'transcribe') {
    const file = process.argv[3];
    if (!file) {
        console.error("❌ Erreur: Pour le mode 'transcribe', spécifiez un fichier audio.");
        console.error("   Exemple: node index.js transcribe monfichier.mp3");
        process.exit(1);
    }
    INPUT_FILE = path.resolve(file);
    if (!fs.existsSync(INPUT_FILE)) {
        console.error(`❌ Erreur: Le fichier '${file}' n'existe pas.`);
        process.exit(1);
    }
    MODE = 'transcribe';
} else {
    MODE = argMode; // 'record' ou 'live'
}

// Les arguments après le mode (et le fichier pour transcribe)
// Le premier arg pour Python est toujours le MODE
const pythonArgs = MODE === 'transcribe' 
    ? [MODE, ...process.argv.slice(4)] 
    : [MODE, ...process.argv.slice(3)];

// --- UI STATE ---
const state = {
    isSpeaking: false,
    isPaused: false, // Nouvel état Pause
    queueSize: 0
};

function updateUI(text = "") {
    if (MODE === 'record' || MODE === 'transcribe') return;
    
    let icon = state.isSpeaking ? "🗣️" : "👂";
    let status = state.isSpeaking ? "Vocal détecté..." : "En écoute...";
    
    if (state.isPaused) {
        icon = "⏸️";
        status = "EN PAUSE (Appuie sur 'r' pour reprendre)";
    }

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
            const args = ['-u', PYTHON_SCRIPT, ...pythonArgs];
            if (MODE !== 'transcribe') console.log(`🔌 Lancement Python...`);
            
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

    /**
     * @typedef {Object} ReadyMessage
     * @property {'ready'} status
     * @property {string} message
     */

    /**
     * @typedef {Object} SuccessMessage
     * @property {'success'} status
     * @property {string} text
     * @property {string} [file]
     */

    /**
     * @typedef {Object} ErrorMessage
     * @property {'error'} status
     * @property {string} message
     */

    /**
     * @typedef {ReadyMessage | SuccessMessage | ErrorMessage} WhisperMessage
     */

    /**
     * @param {WhisperMessage} msg
     */
    handleMessage(msg, resolve) {
        if (msg.status === 'ready') {
            if (MODE !== 'transcribe') console.log(`✅ ${msg.message}`);
            this.ready = true;
            resolve();
        } else if (msg.status === 'success') {
            
            if (MODE === 'live') {
                this.decrementQueue();
                if (msg.text.trim()) process.stdout.write(`\r\x1b[K💬 \x1b[36m${msg.text}\x1b[0m\n`);
                updateUI();
            } else {
                // Mode Record ou Transcribe : On affiche et on quitte
                console.log(`\n📝 Transcription :\n------------------\n\x1b[32m${msg.text}\x1b[0m\n------------------`);
                process.exit(0);
            }

            // Nettoyage fichiers temporaires (sauf si c'est le fichier source utilisateur !)
            if (msg.file && fs.existsSync(msg.file) && msg.file !== INPUT_FILE) {
                fs.unlinkSync(msg.file);
            }
        } else if (msg.status === 'error') {
            if (MODE === 'live') this.decrementQueue();
            console.error(`⚠️ Erreur: ${msg.message}`);
            if (MODE === 'transcribe') process.exit(1);
        }
    }
    /**
     * 
     * @param {string} filePath 
     * @returns 
     */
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

// --- MODE FICHIER ---
function startFileMode(engine) {
    console.log(`📂 Traitement du fichier : ${INPUT_FILE}`);
    console.log("⏳ Veuillez patienter, transcription en cours...");
    engine.transcribe(INPUT_FILE);
}

// --- MODE LIVE (VAD + PAUSE) ---
function startLiveMode(engine) {
    console.log("🎙️  MODE LIVE ACTIF");
    console.log("   [p] = Pause  |  [r] = Reprendre  |  [Ctrl+C] = Quitter");

    // Gestion des touches clavier (Pause/Resume)
    readline.emitKeypressEvents(process.stdin);
    if (process.stdin.isTTY) process.stdin.setRawMode(true);

    process.stdin.on('keypress', (str, key) => {
        if (key.ctrl && key.name === 'c') {
            process.exit();
        }
        if (key.name === 'p') {
            state.isPaused = true;
            updateUI();
        }
        if (key.name === 'r') {
            state.isPaused = false;
            updateUI();
        }
    });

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
        // Si en PAUSE ou WARMUP, on ignore les données
        if (state.isPaused || Date.now() - STARTUP_TIME < 2000) return;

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
        
        // Reset
        audioBuffer = [];
        state.isSpeaking = false;
        silenceStart = null;
        updateUI();

        if (buffer.length < 16000) return; // < 0.5s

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
    header.write('RIFF', 0); header.writeUInt32LE(36 + buffer.length, 4);
    header.write('WAVE', 8); header.write('fmt ', 12);
    header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22); header.writeUInt32LE(16000, 24);
    header.writeUInt32LE(32000, 28); header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34); header.write('data', 36);
    header.writeUInt32LE(buffer.length, 40);
    fs.writeFileSync(filepath, Buffer.concat([header, buffer]));
}

// --- MAIN LAUNCHER ---
const engine = new WhisperEngine();

// On attend que Python soit prêt avant de lancer la logique audio
await engine.start();

if (MODE === 'transcribe') {
    startFileMode(engine);
} else if (MODE === 'record') {
    startManualMode(engine);
} else {
    startLiveMode(engine); // Défaut
}