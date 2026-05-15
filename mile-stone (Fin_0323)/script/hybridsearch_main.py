from news_project.script.hybridsearch_llm import (
    expand_query,
    classify_stance,
    summarize,
    hybrid_search_expanded
)

if __name__ == "__main__":
    q = input("검색어 입력: ")
    res = hybrid_search_expanded(q)
    print(res)
