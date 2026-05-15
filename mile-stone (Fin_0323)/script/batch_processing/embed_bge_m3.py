import os
import pandas as pd
from sentence_transformers import SentenceTransformer

# 프로젝트 루트 경로 자동 계산
# embed_bge_m3.py가 news_project/script/ 안에 있으므로
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
BASE_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, ".."))  # news_project/

# CSV 경로 자동 설정
CSV_PATH = os.path.join(BASE_DIR, "data", "articles_with_content.csv")

print("CSV PATH:", CSV_PATH)

# CSV 불러오기
df = pd.read_csv(CSV_PATH)
print("Loaded rows:", len(df))

# 모델 로드
model = SentenceTransformer("BAAI/bge-m3")

# 컬럼 이름이 'content'라고 가정
texts = df["content"].fillna("").tolist()

# 임베딩
embeddings = model.encode(texts, batch_size=8, show_progress_bar=True)

print("Embedding shape:", embeddings.shape)

# numpy 저장
OUTPUT_PATH = os.path.join(BASE_DIR, "data", "bge_m3_embeddings.npy")
import numpy as np
np.save(OUTPUT_PATH, embeddings)

print("Saved embeddings to:", OUTPUT_PATH)
