# syntax=docker/dockerfile:1
# ScoreBird Service Dockerfile
FROM python:3.11-slim

# Tesseract's English data. The tesserocr and OpenCV wheels bundle their own
# native libraries, so nothing else is needed. Keep this small: Cloudflare's
# registry times out on big layers, which fails the whole deploy.
RUN apt-get update && \
    apt-get install -y --no-install-recommends tesseract-ocr-eng tesseract-ocr-osd \
    && rm -rf /var/lib/apt/lists/*

# Set Tesseract data path
ENV TESSDATA_PREFIX=/usr/share/tesseract-ocr/5/tessdata

WORKDIR /app

# Copy requirements first for caching
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Get ScoreBird from GitHub (not a pip package)
ADD https://github.com/GarrettBeatty/ScoreBird.git /app/ScoreBird

# Create signups directory for players.json
RUN mkdir -p /app/ScoreBird/signups

# Start with an empty player list; /api/parse sends the real one with each request
RUN echo "{}" > /app/ScoreBird/signups/players.json

# Set PYTHONPATH to include ScoreBird root (code uses "from src.x import y")
ENV PYTHONPATH="${PYTHONPATH}:/app/ScoreBird"

# Copy application code
COPY main.py .

# Expose port
EXPOSE 8000

# Run the FastAPI service
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
