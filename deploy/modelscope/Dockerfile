FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_INDEX_URL=https://mirrors.aliyun.com/pypi/simple/ \
    PIP_TRUSTED_HOST=mirrors.aliyun.com \
    PIP_NO_CACHE_DIR=1

RUN pip install modelscope-mcp-server

COPY start.py /app/start.py

EXPOSE 8000

CMD ["python", "/app/start.py"]
