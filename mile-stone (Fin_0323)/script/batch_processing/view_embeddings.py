import numpy as np
import pandas as pd
import os

# CSV & embedding paths
BASE_DIR = os.path.dirname(os.path.dirname(__file__))
CSV_PATH = os.path.join(BASE_DIR, "data", "articles_with_content.csv")
EMBED_PATH = os.path.join(BASE_DIR, "data", "bge_m3_embeddings.npy")

# Load
print("Embedding shape:", np.load(EMBED_PATH).shape)
emb = np.load(EMBED_PATH)
df = pd.read_csv(CSV_PATH)

print("\n=== 첫 번째 임베딩 벡터 일부 ===")
print(emb[0][:20])

print("\n=== 첫 번째 기사 제목 ===")
print(df.iloc[0]["article_title"])

print("\n=== 첫 번째 기사 내용 앞 200자 ===")
print(df.iloc[0]["content"][:200])
