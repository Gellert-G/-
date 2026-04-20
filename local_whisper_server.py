import os
import tempfile
import traceback
from pathlib import Path

from flask import Flask, jsonify, request
from flask_cors import CORS
from faster_whisper import WhisperModel


HOST = os.environ.get("WHISPER_HOST", "127.0.0.1")
PORT = int(os.environ.get("WHISPER_PORT", "8765"))
MODEL_NAME = os.environ.get("WHISPER_MODEL", "small")
DEVICE = os.environ.get("WHISPER_DEVICE", "cpu")
COMPUTE_TYPE = os.environ.get("WHISPER_COMPUTE_TYPE", "int8")

ALLOWED_EXTENSIONS = {
    ".wav",
    ".mp3",
    ".m4a",
    ".ogg",
    ".webm",
    ".mp4",
    ".mpeg",
    ".mpga"
}

app = Flask(__name__)
CORS(app)


def create_model() -> WhisperModel:
    return WhisperModel(
        MODEL_NAME,
        device=DEVICE,
        compute_type=COMPUTE_TYPE
    )

model = None
model_load_error = None


def get_model() -> WhisperModel:
    global model
    global model_load_error

    if model is not None:
        return model

    try:
        model = create_model()
        model_load_error = None
        return model
    except Exception as exc:
        model_load_error = str(exc)
        raise


def save_upload(upload) -> Path:
    suffix = Path(upload.filename or "chunk.webm").suffix.lower() or ".webm"
    if suffix not in ALLOWED_EXTENSIONS:
        suffix = ".webm"

    temp_dir = Path(tempfile.gettempdir()) / "bb-whisper-chunks"
    temp_dir.mkdir(parents=True, exist_ok=True)

    fd, temp_path = tempfile.mkstemp(prefix="chunk_", suffix=suffix, dir=temp_dir)
    os.close(fd)
    destination = Path(temp_path)
    upload.save(destination)
    return destination


@app.get("/health")
def health():
    return jsonify({
        "status": "ok",
        "model_name": MODEL_NAME,
        "device": DEVICE,
        "compute_type": COMPUTE_TYPE,
        "model_loaded": model is not None,
        "model_load_error": model_load_error
    })


@app.post("/transcribe")
def transcribe():
    if "audio" not in request.files:
        return jsonify({"error": "missing audio file"}), 400

    upload = request.files["audio"]
    language = (request.form.get("language") or "zh").strip() or "zh"
    prompt = (request.form.get("prompt") or "").strip() or None

    temp_path = save_upload(upload)
    try:
        active_model = get_model()
        segments, info = active_model.transcribe(
            str(temp_path),
            language=language,
            initial_prompt=prompt,
            vad_filter=True,
            beam_size=5
        )

        items = []
        texts = []
        for segment in segments:
            text = segment.text.strip()
            if not text:
                continue
            items.append({
                "start": round(segment.start, 2),
                "end": round(segment.end, 2),
                "text": text
            })
            texts.append(text)

        return jsonify({
            "text": " ".join(texts).strip(),
            "segments": items,
            "language": info.language,
            "duration": round(info.duration, 2) if info.duration else None
        })
    except Exception as exc:
        traceback.print_exc()
        return jsonify({
            "error": str(exc),
            "error_type": type(exc).__name__
        }), 500
    finally:
        try:
            temp_path.unlink(missing_ok=True)
        except OSError:
            pass


if __name__ == "__main__":
    print(f"Starting local Whisper server on http://{HOST}:{PORT}")
    print(f"Model={MODEL_NAME}, device={DEVICE}, compute_type={COMPUTE_TYPE}")
    print("Health endpoint will be available immediately; the model loads on first transcription request.")
    app.run(host=HOST, port=PORT, debug=False)
