import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import record from 'node-record-lpcm16';
import _VAD from 'node-vad';

const VAD = _VAD.default || _VAD;

// --- CONFIG ---
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMP_DIR = path.join(__dirname, 'temp');
const PYTHON_SCRIPT = path.join(__dirname, 'whisperWorker.py');
const SILENCE_THRESHOLD = 1000; 

const isWin = process.platform === "win32";
const venvPath = path.join(__dirname, 'venv', isWin ? 'Scripts' : 'bin', isWin ? 'python.exe' : 'python');

if (!fs.existsSync(TEMP_DIR)) fs.mkdirSync(TEMP_DIR);

// --- UI STATE MANAGER ---
const state = {
    isSpeaking: false,
    queueSize: 0
};

function updateUI() {
    const icon = state.isSpeaking ? "🗣️" : "👂";
    const status = state.isSpeaking ? "Vocal détecté..." : "En attente...";
    // Si la file est à 0, on affiche rien, sinon on affiche le nombre
    const queue = state.queueSize > 0 ? `[Traitements en cours: ${state.queueSize}]` : "";
    
    process.stdout.write(`\r\x1b[K${icon} ${status} ${queue}`);
}

// --- MOTEUR WHISPER ---
class WhisperEngine {
    constructor() {
        this.process = null;
        this.ready = false;
    }

    start() {
        return new Promise((resolve) => {
            this.process = spawn(venvPath, ['-u', PYTHON_SCRIPT]);
            
            this.process.stdout.on('data', (data) => {
                const lines = data.toString().split('\n');
                lines.forEach(line => {
                    if (!line.trim()) return;
                    try {
                        const msg = JSON.parse(line);
                        this.handleMessage(msg, resolve);
                    } catch (e) {
                        // Logs bruts Python (erreurs C++, warnings, etc)
                        // console.log("RAW:", line); 
                    }
                });
            });
            
            // Si Python crash, on décrémente tout pour ne pas bloquer l'UI
            this.process.on('close', () => {
                state.queueSize = 0;
                updateUI();
            });
        });
    }

    handleMessage(msg, resolve) {
        if (msg.status === 'ready') {
            console.log(`✅ ${msg.message}`);
            this.ready = true;
            resolve();
        } 
        else if (msg.status === 'success') {
            this.decrementQueue();
            // On n'affiche le texte que s'il n'est pas vide
            if (msg.text && msg.text.trim().length > 0) {
                process.stdout.write(`\r\x1b[K💬 \x1b[36m${msg.text}\x1b[0m\n`); 
            }
            updateUI(); // Remettre la ligne de status
            if (msg.file && fs.existsSync(msg.file)) fs.unlinkSync(msg.file);
        }
        else if (msg.status === 'error') {
            this.decrementQueue();
            // On ignore les erreurs silencieuses, mais on débloque la file
            updateUI();
        }
    }

    transcribe(filePath) {
        if (!this.ready) return;
        
        state.queueSize++;
        updateUI();
        
        const payload = JSON.stringify({ action: 'transcribe', path: filePath });
        this.process.stdin.write(payload + '\n');
    }

    decrementQueue() {
        if (state.queueSize > 0) state.queueSize--;
    }
}

// --- LOGIQUE VAD ---
function startVAD(engine) {
    console.log("🎤 Initialisation du VAD...");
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

    console.log("👂 Prêt !");

    micStream.on('data', async (chunk) => {
        // Ignorer les 2 premières secondes (bruit micro à l'allumage)
        if (Date.now() - STARTUP_TIME < 2000) return;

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
                    
                    if (Date.now() - silenceStart > SILENCE_THRESHOLD) {
                        saveAndSend();
                    }
                }
                break;
        }
    });

    function saveAndSend() {
        if (audioBuffer.length === 0) return;

        const bufferToProcess = Buffer.concat(audioBuffer);
        
        // Reset immédiat
        audioBuffer = [];
        state.isSpeaking = false;
        silenceStart = null;
        updateUI();

        // Filtre : Si < 0.3s de son, c'est du bruit, on jette.
        // 16000hz * 2 bytes * 0.3s = 9600 bytes
        if (bufferToProcess.length < 9600) return;

        const filename = path.join(TEMP_DIR, `speech_${Date.now()}.wav`);
        
        // Écriture SYNCHRONE (Bloquante mais sûre pour éviter les race conditions)
        try {
            writeWavSync(filename, bufferToProcess);
            // Une fois écrit, on envoie DIRECT
            engine.transcribe(filename);
        } catch (e) {
            console.error("Erreur écriture fichier:", e);
        }
    }
}

// Helper pour écrire un WAV propre sans dépendance stream asynchrone
function writeWavSync(filepath, buffer) {
    const header = Buffer.alloc(44);
    
    // RIFF identifier
    header.write('RIFF', 0);
    // file length
    header.writeUInt32LE(36 + buffer.length, 4);
    // RIFF type
    header.write('WAVE', 8);
    // format chunk identifier
    header.write('fmt ', 12);
    // format chunk length
    header.writeUInt32LE(16, 16);
    // sample format (raw)
    header.writeUInt16LE(1, 20);
    // channel count
    header.writeUInt16LE(1, 22);
    // sample rate
    header.writeUInt32LE(16000, 24);
    // byte rate (sample rate * block align)
    header.writeUInt32LE(16000 * 2, 28);
    // block align (channel count * bytes per sample)
    header.writeUInt16LE(2, 32);
    // bits per sample
    header.writeUInt16LE(16, 34);
    // data chunk identifier
    header.write('data', 36);
    // data chunk length
    header.writeUInt32LE(buffer.length, 40);

    const fileData = Buffer.concat([header, buffer]);
    fs.writeFileSync(filepath, fileData);
}

// --- MAIN ---
const engine = new WhisperEngine();
await engine.start();
startVAD(engine);