# syntax=docker/dockerfile:1
# WingStats Discord bot. Runs as a Cloudflare Container kept awake by the Worker's cron trigger.
FROM python:3.11-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY discord_bot.py .

ENV PYTHONUNBUFFERED=1
# Health endpoint the Worker pings
EXPOSE 8080

CMD ["python", "discord_bot.py"]
