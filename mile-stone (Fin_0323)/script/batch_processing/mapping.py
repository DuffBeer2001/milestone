from elasticsearch import Elasticsearch

es = Elasticsearch(
    "https://localhost:9200",
    ca_certs="C:/ES/elasticsearch-9.2.0-windows-x86_64/elasticsearch-9.2.0/config/certs/http_ca.crt",
    basic_auth=("elastic", "6xyUEOxdmt*vgGSe1ysc")
)

print(es.indices.get_mapping(index="news_articles"))
