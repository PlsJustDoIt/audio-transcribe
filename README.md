# 🎙️ Audio Transcribe

Un outil de transcription audio en temps réel utilisant Whisper (faster-whisper) avec détection de voix (VAD) et Node.js.

## 📋 Fonctionnalités

- **Mode Live** : Transcription en temps réel avec détection automatique de la parole (VAD)
- **Mode Record** : Enregistrement manuel avec transcription à la demande
- **Mode Transcribe** : Transcription de fichiers audio existants
- Pause/Reprise dans le mode live
- Interface console interactive
- Nettoyage automatique des fichiers temporaires

## 🛠️ Prérequis

### Système
- **Node.js**
- **Python**
- **Enregistreur audio** : `rec` (Sox) sur macOS/Windows ou `arecord` sur Linux

### Dépendances Python
```bash
pip install faster-whisper
```

### Dépendances Node.js
```bash
npm install
```

## ⚙️ Configuration

Le projet utilise un environnement virtuel Python situé dans `venv/`. Assurez-vous de l'avoir configuré :

```bash
python -m venv venv
source venv/bin/activate  # Linux/macOS
# ou
venv\Scripts\activate  # Windows
pip install faster-whisper
```

## 🚀 Utilisation

### Mode Live (Transcription en temps réel)
```bash
npm run live
# ou
node index.js live
```

**Contrôles :**
- `p` : Mettre en pause
- `r` : Reprendre
- `Ctrl+C` : Quitter

### Mode Record (Dictaphone)
```bash
npm run record
# ou
node index.js record
```

Enregistrez votre audio et appuyez sur `Ctrl+C` pour terminer et obtenir la transcription.

### Mode Transcribe (Fichier existant)
```bash
node index.js transcribe chemin/vers/fichier.mp3
```

Supporte divers formats audio (mp3, wav, m4a, etc.).

## 📁 Structure du projet

```
audio-transcribe/
├── index.js              # Application Node.js principale
├── whisperWorker.py      # Worker Python pour Whisper
├── package.json          # Dépendances Node.js
├── temp/                 # Fichiers audio temporaires (auto-créé)
└── venv/                 # Environnement virtuel Python
```

## 🔧 Configuration avancée

### Modèle Whisper

Dans [whisperWorker.py](whisperWorker.py) :
```python
MODEL_SIZE = "large-v3"  # tiny, base, small, medium, large-v3
DEVICE = "cpu"           # cpu ou cuda (si GPU disponible)
COMPUTE_TYPE = "int8"    # int8, float16
```

Le modèle est automatiquement sélectionné selon le mode :
- **Mode record** : `large-v3` (meilleure qualité)
- **Autres modes** : `small` (plus rapide)

### VAD (Voice Activity Detection)

Dans [index.js](index.js) :
```javascript
const vad = new VAD(VAD.Mode.AGGRESSIVE);  // NORMAL, AGGRESSIVE, VERY_AGGRESSIVE
```

### Paramètres audio

```javascript
sampleRate: 16000,  // Hz
channels: 1,        // Mono
bitDepth: 16        // bits
```

## 🐛 Dépannage


### Permissions microphone
Assurez-vous que votre terminal a l'autorisation d'accéder au microphone dans les paramètres système.

## 📝 Notes

- Les fichiers temporaires sont automatiquement supprimés après transcription
- Le mode live ignore les premiers 2 secondes pour éviter le bruit de démarrage
- Un minimum de 0.5s d'audio est requis pour déclencher une transcription
- Le silence de 1 seconde déclenche la fin d'un segment vocal

## 📄 License

ISC

## 👤 Auteur

Léo Maugeri
