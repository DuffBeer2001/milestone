import os
import sys
from pathlib import Path
from dotenv import load_dotenv
from elasticsearch import Elasticsearch

# 상위 폴더의 .env 파일 로드
env_path = Path(__file__).parent.parent / '.env'
load_dotenv(dotenv_path=env_path)

ELASTIC_PASSWORD = os.getenv("ELASTIC_PASSWORD")
ELASTIC_CLOUD_ID = os.getenv("ELASTIC_CLOUD_ID")

print(f"ELASTIC_CLOUD_ID: {ELASTIC_CLOUD_ID}")
print(f"ELASTIC_PASSWORD: {ELASTIC_PASSWORD[:10]}...")

es = Elasticsearch(
    cloud_id=ELASTIC_CLOUD_ID,
    basic_auth=("elastic", ELASTIC_PASSWORD)
)

print("핑 테스트 중")

try:
    print("es.ping() =", es.ping())
except Exception as e:
    print("ERROR:", e)
