import argparse
import sys
import json
import os
import signal # <--- 1. Import signal

signal.signal(signal.SIGINT, signal.SIG_IGN)

# On désactive les logs inutiles de tensorflow/cuda si présents
os.environ["TF_CPP_MIN_LOG_LEVEL"] = "3"

try:
    from faster_whisper import WhisperModel
except ImportError:
    print(json.dumps({"status": "fatal", "message": "Module 'faster-whisper' manquant. Active ton venv !"}), flush=True)
    sys.exit(1)


# --- GESTION DES ARGUMENTS ---
parser = argparse.ArgumentParser()
parser.add_argument("type", help="Type de worker (transcribe)")
# parser.add_argument("--model", default="small", help="Taille du modèle (tiny, base, small, medium, large)")
# parser.add_argument("--device", default="cpu", help="Device (cpu ou cuda)")
# parser.add_argument("--compute", default="int8", help="Type de calcul (int8, float16)")
args = parser.parse_args()


# DEVICE = args.device
# COMPUTE_TYPE = args.compute


# --- CONFIG ---
MODEL_SIZE = "large-v3" if args.type == "record" else "small"
DEVICE = "cpu" # Change en "cuda" si tu as un GPU Nvidia
COMPUTE_TYPE = "int8"

def main():
    # 1. Chargement du modèle
    print(json.dumps({"status": "loading", "message": f"Chargement du modèle {MODEL_SIZE}..."}), flush=True)
    
    try:
        model = WhisperModel(MODEL_SIZE, device=DEVICE, compute_type=COMPUTE_TYPE)
        print(json.dumps({"status": "ready", "message": "Modèle chargé & prêt."}), flush=True)
    except Exception as e:
        print(json.dumps({"status": "fatal", "message": str(e)}), flush=True)
        sys.exit(1)

    # 2. Boucle d'écoute
    for line in sys.stdin:
        if not line.strip():
            continue
        
        try:
            data = json.loads(line)
            if data.get("action") == "transcribe":
                file_path = data.get("path")
                
                if not os.path.exists(file_path):
                    print(json.dumps({"status": "error", "message": "Fichier audio introuvable"}), flush=True)
                    continue

                # Transcription
                segments, info = model.transcribe(file_path, beam_size=5)
                full_text = " ".join([segment.text for segment in segments]).strip()
                
                # Réponse
                print(json.dumps({
                    "status": "success", 
                    "text": full_text, 
                    "file": file_path,
                    "mode": data.get("mode", "unknown")
                }), flush=True)

        except json.JSONDecodeError:
            pass
        except Exception as e:
            print(json.dumps({"status": "error", "message": str(e)}), flush=True)

if __name__ == "__main__":
    main()