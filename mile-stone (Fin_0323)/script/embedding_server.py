#!/usr/bin/env python3
# -*- coding: utf-8 -*-

import os
import time
from typing import List, Optional

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from sentence_transformers import SentenceTransformer
import torch

# ---------------------------
# Config
# ---------------------------
MODEL_NAME = os.getenv("EMBED_MODEL", "BAAI/bge-m3")
DEVICE = os.getenv("EMBED_DEVICE", "cuda" if torch.cuda.is_available() else "cpu")
NORMALIZE = os.getenv("EMBED_NORMALIZE", "true").lower() == "true"
TITLE_WEIGHT = int(os.getenv("TITLE_WEIGHT", "2"))  # 제목 반복 횟수

app = FastAPI(title="Milestone Embedding Server")

# ---------------------------
# Model warm-load (ONLY ONCE)
# ---------------------------
print(f"[EmbedServer] Loading model: {MODEL_NAME} on {DEVICE} ...")
t0 = time.time()
model = SentenceTransformer(MODEL_NAME, device=DEVICE)
print(f"[EmbedServer] ✅ Model loaded in {time.time() - t0:.2f}s")

# ---------------------------
# Schemas
# ---------------------------
class EmbedRequest(BaseModel):
    title: str
    content: str

class EmbedResponse(BaseModel):
    embedding: List[float]
    dimension: int
    model: str
    device: str
    ms: int

class BatchEmbedRequest(BaseModel):
    items: List[EmbedRequest]

class BatchEmbedResponse(BaseModel):
    embeddings: List[List[float]]
    dimension: int
    model: str
    device: str
    ms: int

# ---------------------------
# Utils
# ---------------------------
def build_text(title: str, content: str) -> str:
    # 기존 스크립트 로직 그대로: 제목 반복으로 가중치 부여
    title_part = " ".join([title] * TITLE_WEIGHT)
    return f"{title_part} {content}".strip()

# ---------------------------
# Routes
# ---------------------------
@app.get("/health")
def health():
    return {
        "ok": True,
        "model": MODEL_NAME,
        "device": DEVICE,
        "normalize": NORMALIZE,
        "title_weight": TITLE_WEIGHT
    }

@app.post("/embed", response_model=EmbedResponse)
def embed(req: EmbedRequest):
    try:
        text = build_text(req.title, req.content)

        t0 = time.time()
        embedding = model.encode(
            text,
            show_progress_bar=False,
            normalize_embeddings=NORMALIZE
        )
        ms = int((time.time() - t0) * 1000)

        return {
            "embedding": embedding.tolist(),
            "dimension": len(embedding),
            "model": MODEL_NAME,
            "device": DEVICE,
            "ms": ms
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/embed_batch", response_model=BatchEmbedResponse)
def embed_batch(req: BatchEmbedRequest):
    try:
        texts = [build_text(i.title, i.content) for i in req.items]

        t0 = time.time()
        embeddings = model.encode(
            texts,
            show_progress_bar=False,
            normalize_embeddings=NORMALIZE
        )
        ms = int((time.time() - t0) * 1000)

        embeddings_list = [e.tolist() for e in embeddings]
        dim = len(embeddings_list[0]) if embeddings_list else 0

        return {
            "embeddings": embeddings_list,
            "dimension": dim,
            "model": MODEL_NAME,
            "device": DEVICE,
            "ms": ms
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
