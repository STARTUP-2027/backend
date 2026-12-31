FROM python:3.11-slim
RUN apt-get update && apt-get install -y --no-install-recommends g++ nlohmann-json3-dev default-jdk-headless libgoogle-gson-java nodejs && rm -rf /var/lib/apt/lists/*
USER 65534:65534
WORKDIR /tmp
