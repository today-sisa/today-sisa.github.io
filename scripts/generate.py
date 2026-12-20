#!/usr/bin/env python3
"""오늘의 시사 — 매일 아침 뉴스 선정 + 학습지 생성

GitHub Actions에서 실행됩니다.
  python scripts/generate.py            # 오늘 것 만들기 (주말·방학이면 건너뜀)
  python scripts/generate.py --force    # 주말·방학이어도 만들기
  python scripts/generate.py --hide 2026-10-30     # 그날 뉴스 숨기기
  python scripts/generate.py --unhide 2026-10-30   # 다시 보이기
  python scripts/generate.py --mock     # 인터넷 없이 테스트 자료로 실행

필요한 비밀값(환경변수): GEMINI_API_KEY, YOUTUBE_API_KEY(없으면 영상 없이 진행)
"""
from __future__ import annotations

import argparse
import datetime as dt
import html
import json
import os
import re
import sys
import time
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
ARCHIVE = DATA / "archive"
PROMPTS = ROOT / "prompts"
FIXTURES = ROOT / "tests" / "fixtures"
KST = dt.timezone(dt.timedelta(hours=9))
UA = "Mozilla/5.0 (compatible; TodayNewsForKids/1.0; +https://github.com)"

MOCK = False
RUN: dict = {"feeds": [], "notes": []}  # 실행 요약 (data/last_run.json 으로 저장)


def log(*a):
    print("[오늘의시사]", *a, flush=True)


# ─────────────────────────── 설정·날짜 ───────────────────────────

def load_config() -> dict:
    return json.loads((ROOT / "config.json").read_text(encoding="utf-8"))


def today_kst() -> dt.date:
    return dt.datetime.now(KST).date()


def should_skip(cfg: dict, d: dt.date) -> str | None:
    if cfg.get("weekdays_only", True) and d.weekday() >= 5:
        return "주말"
    if d.isoformat() in cfg.get("skip_dates", []):
        return "쉬는 날(skip_dates)"
    for r in cfg.get("pause_ranges", []):
        if r["from"] <= d.isoformat() <= r["to"]:
            return f"쉬는 기간({r.get('memo', '')})"
    return None


# ─────────────────────────── 네트워크 ───────────────────────────

def http_get(url: str, timeout: int = 20) -> str:
    import requests
    r = requests.get(url, headers={"User-Agent": UA, "Accept-Language": "ko-KR,ko"}, timeout=timeout)
    r.raise_for_status()
    if not r.encoding or r.encoding.lower() == "iso-8859-1":
        r.encoding = r.apparent_encoding
    return r.text


def clean_text(s: str) -> str:
    s = re.sub(r"<[^>]+>", " ", s or "")
    s = html.unescape(s)
    return re.sub(r"\s+", " ", s).strip()


def norm_title(t: str) -> str:
    t = re.sub(r"\[[^\]]*\]|\([^)]*\)|<[^>]*>", "", t)
    t = re.sub(r"\s*[-|]\s*(YTN|KBS|MBC|SBS|JTBC|연합뉴스TV|연합뉴스|KBS 뉴스|MBC 뉴스).*$", "", t)
    return re.sub(r"[^가-힣a-zA-Z0-9]", "", t).lower()


# ─────────────────────────── 1. RSS 후보 수집 ───────────────────────────

def fetch_candidates(cfg: dict) -> list[dict]:
    import feedparser
    now = dt.datetime.now(dt.timezone.utc)
    cutoff = now - dt.timedelta(hours=cfg.get("hours_back", 30))
    items, seen = [], set()
    for i, f in enumerate(cfg["feeds"]):
        try:
            if MOCK:
                raw = (FIXTURES / f"feed{i}.xml").read_text(encoding="utf-8") if (FIXTURES / f"feed{i}.xml").exists() else ""
            else:
                raw = http_get(f["url"])
            parsed = feedparser.parse(raw)
        except Exception as e:  # 한 피드가 막혀도 나머지로 진행
            log(f"피드 실패: {f['source']} ({e})")
            RUN["feeds"].append({"source": f["source"], "via": f.get("via", "direct"), "count": 0,
                                 "error": str(e)[:120]})
            continue
        count = 0
        for e in parsed.entries:
            title = clean_text(e.get("title", ""))
            if f.get("via") == "google":
                title = re.sub(r"\s+-\s+[^-]+$", "", title)  # "제목 - 언론사" 꼬리 제거
            link = e.get("link", "")
            if not title or not link:
                continue
            ts = e.get("published_parsed") or e.get("updated_parsed")
            pub = dt.datetime(*ts[:6], tzinfo=dt.timezone.utc) if ts else now
            if ts and not MOCK and pub < cutoff:
                continue
            key = (f["source"], norm_title(title))
            if key in seen:
                continue
            seen.add(key)
            desc = clean_text(e.get("summary", "") or e.get("description", ""))
            if f.get("via") == "google":
                desc = ""  # 구글 뉴스 요약은 제목 반복이라 버림
            items.append({
                "source": f["source"], "title": title, "desc": desc[:220],
                "link": link, "via": f.get("via", "direct"),
                "pub": pub.astimezone(KST).date().isoformat(),
            })
            count += 1
        log(f"피드 {f['source']}{'(구글)' if f.get('via') == 'google' else ''}: {count}건")
        RUN["feeds"].append({"source": f["source"], "via": f.get("via", "direct"), "count": count,
                             "raw_entries": len(parsed.entries)})
    return items


def recent_used(days: int = 3) -> tuple[set, list]:
    """최근 며칠 동안 1~5순위에 올랐던 뉴스 제목(정규화)과 주제 목록"""
    titles, topics = set(), []
    today = today_kst()
    for k in range(1, days + 1):
        f = ARCHIVE / f"{(today - dt.timedelta(days=k)).isoformat()}.json"
        if not f.exists():
            continue
        try:
            d = json.loads(f.read_text(encoding="utf-8"))
        except Exception:
            continue
        for it in d.get("items", [d.get("main", {})] if d.get("main") else []):
            for t in [it.get("original_title", "")] + list(it.get("member_titles", [])):
                if t:
                    titles.add(norm_title(t))
            if it.get("topic"):
                topics.append(it["topic"])
    return titles, topics


def apply_banned(cfg: dict, items: list[dict]) -> list[dict]:
    banned = cfg.get("banned_words", [])
    kept = [it for it in items if not any(b in it["title"] or b in it["desc"] for b in banned)]
    log(f"금지어 필터: {len(items)} → {len(kept)}건")
    used, _ = recent_used(cfg.get("recent_days", 3))
    if used:
        before = len(kept)
        kept = [it for it in kept if norm_title(it["title"]) not in used]
        log(f"최근에 다룬 뉴스 빼기: {before} → {len(kept)}건")
    # 언론사별로 골고루 섞기 (한 언론사가 후보 칸을 다 차지하지 않도록)
    by_src: dict[str, list] = {}
    for it in kept:
        by_src.setdefault(it["source"], []).append(it)
    limit = cfg.get("max_candidates", 90)
    out, i = [], 0
    while len(out) < limit and any(i < len(v) for v in by_src.values()):
        for v in by_src.values():
            if i < len(v) and len(out) < limit:
                out.append(v[i])
        i += 1
    RUN["candidates_by_source"] = {k: sum(1 for x in out if x["source"] == k) for k in by_src}
    log("후보 언론사 분포:", RUN["candidates_by_source"])
    for n, it in enumerate(out):
        it["id"] = n
    return out


# ─────────────────────────── Gemini ───────────────────────────

_dead_models: set = set()


START = time.time()
BUDGET_MIN = float(os.environ.get("TIME_BUDGET_MIN", "50"))   # 깃허브 제한 60분 안에서 저장까지 마치도록
_slow = {}   # 모델별 시간 초과 횟수


def minutes_left() -> float:
    return BUDGET_MIN - (time.time() - START) / 60


def gemini(cfg: dict, prompt: str, mock_name: str, temperature: float = 0.4) -> dict:
    if MOCK:
        return json.loads((FIXTURES / mock_name).read_text(encoding="utf-8"))
    import requests
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        raise SystemExit("GEMINI_API_KEY 비밀값이 없습니다. 설치 안내 2단계를 확인하세요.")
    body = {
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {"temperature": temperature, "responseMimeType": "application/json"},
    }
    models = list(cfg["gemini_models"])
    waits = [60, 120, 240, 480]   # 모든 모델이 바쁠 때(503 등) 기다렸다 다시 — 합쳐서 최대 15분
    for rnd in range(len(waits) + 1):
        result, errors, busy = _gemini_round(models, body, key)
        if result is not None:
            return result
        if rnd == 0:   # 처음 실패하면, 지금 쓸 수 있는 다른 flash 모델을 찾아 뒤에 붙임 (모델 이름이 바뀌어도 버팀)
            extra = _discover_models(key, models)
            if extra:
                log(f"쓸 수 있는 다른 모델 찾음: {extra}")
                models += extra
                result, errors2, busy2 = _gemini_round(extra, body, key)
                if result is not None:
                    return result
                errors += errors2
                busy = busy or busy2
        RUN.setdefault("gemini_errors", []).extend(e for e in errors if e not in RUN.get("gemini_errors", []))
        if not busy or rnd == len(waits) or minutes_left() < waits[rnd] / 60 + 10:
            raise RuntimeError(f"Gemini 호출 실패: {' / '.join(errors)}")
        log(f"제미나이 모델이 모두 바빠요 → {waits[rnd] // 60}분 뒤 다시 시도 ({rnd + 1}/{len(waits)})")
        time.sleep(waits[rnd])
    raise RuntimeError("Gemini 호출 실패")


def _discover_models(key: str, known: list[str]) -> list[str]:
    import requests
    try:
        r = requests.get("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200",
                         headers={"x-goog-api-key": key}, timeout=30)
        names = [m["name"].split("/", 1)[1] for m in r.json().get("models", [])
                 if "generateContent" in m.get("supportedGenerationMethods", [])]
    except Exception:
        return []
    skip = ("image", "tts", "audio", "live", "embedding", "preview", "exp", "thinking")
    out = [n for n in names if "flash" in n and n not in known and n not in _dead_models and not any(k in n for k in skip)]
    return out[:3]


def _gemini_round(models: list[str], body: dict, key: str):
    """모델을 차례로 한 번씩 시도. (결과, 오류 목록, '잠깐 바쁜 것'이었는지)"""
    import requests
    last, errors, busy = None, [], False
    for model in models:
        if model in _dead_models:
            continue
        last = None
        for attempt in range(3):
            try:
                r = requests.post(
                    f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                    headers={"x-goog-api-key": key, "Content-Type": "application/json"},
                    json=body, timeout=150,
                )
                if r.status_code == 429 and ("PerDay" in r.text or "per day" in r.text.lower()):
                    last = f"{model} 오늘 무료 한도 다 씀"
                    _dead_models.add(model)  # 오늘은 이 모델 건너뜀
                    break
                if r.status_code in (429, 500, 502, 503, 504):
                    last = f"{model} {r.status_code}"
                    busy = True
                    time.sleep(15 * (attempt + 1))
                    continue
                if r.status_code in (400, 403, 404):
                    last = f"{model} 사용 불가({r.status_code})"
                    _dead_models.add(model)
                    break
                r.raise_for_status()
                text = r.json()["candidates"][0]["content"]["parts"][0]["text"]
                text = re.sub(r"^```(json)?|```$", "", text.strip()).strip()
                log(f"Gemini 응답 받음 ({model})")
                RUN["model"] = model
                return json.loads(text), errors, busy
            except (json.JSONDecodeError, KeyError, IndexError) as e:
                last = f"{model} 응답 형식 오류 {e}"
                time.sleep(3)
            except requests.exceptions.RequestException as e:  # 시간 초과·연결 끊김 → 바로 다음 모델로
                last = f"{model} 연결 문제 {str(e)[:80]}"
                busy = True
                _slow[model] = _slow.get(model, 0) + 1
                if _slow[model] >= 2:
                    _dead_models.add(model)  # 오늘 두 번 응답이 없으면 이번 실행에서는 건너뜀
                log(f"Gemini 응답 없음 → 다음 모델로 넘어감: {model} (오늘 {_slow[model]}번째)")
                break
        if last:
            errors.append(last)
    return None, errors, busy


# ─────────────────────────── 2. 선정 ───────────────────────────

def recent_topics(n: int = 7) -> list[str]:
    idx = DATA / "index.json"
    if not idx.exists():
        return []
    try:
        return [e.get("topic", "") for e in json.loads(idx.read_text(encoding="utf-8"))[:n]]
    except Exception:
        return []


def build_select_prompt(cfg: dict, cands: list[dict]) -> str:
    tpl = (PROMPTS / "select.md").read_text(encoding="utf-8")
    rule = ("- **지금은 선거 기간이다. 정책 뉴스도 모두 제외한다.**"
            if cfg.get("election_mode") else "")
    tpl = tpl.replace("{{ELECTION_RULE}}", rule)
    lines = [f'{c["id"]}. [{c["source"]}·{c.get("pub", "")[5:]}] {c["title"]}' + (f' — {c["desc"]}' if c["desc"] else "")
             for c in cands]
    _, topics = recent_used(cfg.get("recent_days", 3))
    recent = ", ".join(dict.fromkeys(t for t in topics + recent_topics() if t)) or "없음"
    return f"{tpl}\n\n[최근 3일 동안 다룬 주제]\n{recent}\n\n[후보 기사 목록]\n" + "\n".join(lines)


def validate_picks(cfg: dict, raw: dict, cands: list[dict], limit: int = 5, cat_max: int = 2) -> list[dict]:
    by_id = {c["id"]: c for c in cands}
    picks, used, cat_count = [], set(), {}
    for p in sorted(raw.get("picks", []), key=lambda x: x.get("rank", 99)):
        members = [m for m in p.get("members", []) if isinstance(m, int) and m in by_id and m not in used]
        if not members:
            continue
        main = p.get("main") if p.get("main") in members else members[0]
        # 방송사 기사를 대표로
        bc = [m for m in members if by_id[m]["source"] in cfg["broadcasters"]]
        if by_id[main]["source"] not in cfg["broadcasters"] and bc:
            main = bc[0]
        cat = p.get("category", "기타")
        if cat_count.get(cat, 0) >= cat_max:
            continue
        typ = p.get("type", "useful")
        sources = {by_id[m]["source"] for m in members}
        if typ == "media" and len(sources) < 2:
            typ = "useful"
        if typ not in ("useful", "debate", "media"):
            typ = "useful"
        # 다시 한번 금지어
        if any(b in by_id[main]["title"] for b in cfg["banned_words"]):
            continue
        career = p.get("career") is True
        cat_count[cat] = cat_count.get(cat, 0) + 1
        used.update(members)
        picks.append({
            "members": members, "main": main, "category": cat, "type": typ, "career": career,
            "score": p.get("score"), "topic": str(p.get("topic", ""))[:20],
            "reason": str(p.get("reason", ""))[:120],
        })
        if len(picks) == limit:
            break
    for i, p in enumerate(picks):
        p["rank"] = i + 1
    return picks


# ─────────────────────────── 3. 본문 (1순위만) ───────────────────────────

def fetch_body(url: str) -> str:
    if MOCK:
        f = FIXTURES / "body.txt"
        return f.read_text(encoding="utf-8") if f.exists() else ""
    from bs4 import BeautifulSoup
    try:
        soup = BeautifulSoup(http_get(url), "html.parser")
    except Exception as e:
        log(f"본문 실패: {e}")
        return ""
    for t in soup(["script", "style", "noscript", "iframe", "header", "footer", "nav", "aside", "form"]):
        t.decompose()
    best = ""
    for sel in ["article", "#articleBodyContents", "#newsct_article", ".article_body", "#CmAdContent",
                ".news_text", "#cont_newstext", ".text_area", ".article-body", "#article-view-content-div",
                ".story-news", "#articleWrap", ".news_body"]:
        node = soup.select_one(sel)
        if node:
            txt = clean_text(node.get_text(" "))
            if len(txt) > len(best):
                best = txt
    if len(best) < 300:
        paras = [clean_text(p.get_text(" ")) for p in soup.find_all("p")]
        best = " ".join(p for p in paras if len(p) > 40)
    return best[:3500]


def gather_body(pick: dict, by_id: dict) -> str:
    order = [pick["main"]] + [m for m in pick["members"] if m != pick["main"]]
    for m in order:
        c = by_id[m]
        if c["via"] == "google":  # 구글 뉴스 링크는 본문을 바로 못 읽음
            continue
        body = fetch_body(c["link"])
        if len(body) > 200:
            log(f"본문 확보: {c['source']} {len(body)}자")
            return body
    log("본문 없이 RSS 요약만으로 진행")
    return ""


# ─────────────────────────── 4. 유튜브 영상 ───────────────────────────

_channel_cache: dict = {}


def yt_get(path: str, params: dict) -> dict:
    import requests
    params = dict(params, key=os.environ["YOUTUBE_API_KEY"])
    r = requests.get(f"https://www.googleapis.com/youtube/v3/{path}", params=params, timeout=20)
    r.raise_for_status()
    return r.json()


def resolve_channels(cfg: dict) -> dict:
    """handle → channelId. 실패한 채널은 제목으로만 확인."""
    if _channel_cache:
        return _channel_cache
    cache_f = DATA / "channels.json"
    try:  # 채널 번호는 잘 안 바뀌어서 저장해 두고 씀 (유튜브 사용량 절약)
        saved = json.loads(cache_f.read_text(encoding="utf-8"))
        if saved.get("handles") == [c["handle"] for c in cfg["youtube_channels"]]:
            by_name = {c["name"]: c for c in cfg["youtube_channels"]}
            for cid, name in saved["ids"].items():
                if name in by_name:
                    _channel_cache[cid] = by_name[name]
            if _channel_cache:
                return _channel_cache
    except Exception:
        pass
    for ch in cfg["youtube_channels"]:
        try:
            res = yt_get("channels", {"part": "id,snippet", "forHandle": ch["handle"]})
            items = res.get("items", [])
            if items:
                _channel_cache[items[0]["id"]] = ch
                log(f"채널 확인: {ch['name']} → {items[0]['snippet']['title']}")
            else:
                log(f"채널 확인 실패: {ch['name']} ({ch['handle']}) — config.json의 handle을 확인하세요")
        except Exception as e:
            log(f"채널 확인 오류: {ch['name']} {e}")
    if _channel_cache:
        cache_f.write_text(json.dumps({"handles": [c["handle"] for c in cfg["youtube_channels"]],
                                       "ids": {k: v["name"] for k, v in _channel_cache.items()}},
                                      ensure_ascii=False, indent=1), encoding="utf-8")
    return _channel_cache


def find_videos(cfg: dict, pick: dict, by_id: dict) -> list[dict]:
    if MOCK:
        f = FIXTURES / "videos.json"
        return json.loads(f.read_text(encoding="utf-8")) if f.exists() else []
    if not os.environ.get("YOUTUBE_API_KEY"):
        log("YOUTUBE_API_KEY 없음 → 영상 없이 진행")
        return []
    ids = resolve_channels(cfg)
    title_map = {t: ch for ch in cfg["youtube_channels"] for t in ch["titles"]}
    after = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=cfg.get("hours_back", 72) + 12)).strftime("%Y-%m-%dT%H:%M:%SZ")
    queries = []
    for m in [pick["main"]] + pick["members"]:
        q = re.sub(r"\[[^\]]*\]|\([^)]*\)|[\"'“”‘’…]", " ", by_id[m]["title"])
        q = re.sub(r"\s+", " ", q).strip()
        if q and q not in queries:
            queries.append(q)
    found, seen = [], set()
    for q in queries[:1]:  # 뉴스당 검색 1번 (유튜브 사용량 절약)
        try:
            res = yt_get("search", {"part": "snippet", "q": q, "type": "video", "maxResults": 25,
                                    "publishedAfter": after, "regionCode": "KR", "relevanceLanguage": "ko",
                                    "videoEmbeddable": "true", "safeSearch": "strict"})
        except Exception as e:
            log(f"유튜브 검색 오류: {e}")
            break
        for it in res.get("items", []):
            sn, vid = it["snippet"], it["id"].get("videoId")
            ch = ids.get(sn["channelId"]) or title_map.get(sn["channelTitle"])
            if not vid or not ch or vid in seen:
                continue
            seen.add(vid)
            found.append({"id": vid, "title": html.unescape(sn["title"]), "channel": ch["name"],
                          "kind": ch["kind"]})
    titles = [by_id[m]["title"] for m in pick["members"]]
    for v in found:
        v["match"] = max(title_sim(v["title"], t) for t in titles)
    found.sort(key=lambda v: (-(v["match"] >= MATCH_MIN), 0 if v["kind"] == "news" else 1, -v["match"]))
    log(f"공식 채널 영상 후보 {len(found)}개 (제목이 비슷한 것 {sum(v['match'] >= MATCH_MIN for v in found)}개)")
    return found[:8]


MATCH_MIN = 0.18


def _bigrams(t: str) -> set:
    t = re.sub(r"[^가-힣a-zA-Z0-9]", "", re.sub(r"\[[^\]]*\]|\([^)]*\)|/.*$", "", t)).lower()
    return {t[i:i + 2] for i in range(len(t) - 1)}


def title_sim(a: str, b: str) -> float:
    """기사 제목과 영상 제목이 같은 뉴스인지 대략 보는 값 (0~1)"""
    x, y = _bigrams(a), _bigrams(b)
    if not x or not y:
        return 0.0
    return len(x & y) / min(len(x), len(y))


# ─────────────────────────── 5. 학습지 ───────────────────────────

def build_worksheet_prompt(pick: dict, by_id: dict, body: str, videos: list[dict], d: dt.date) -> str:
    tpl = (PROMPTS / "worksheet.md").read_text(encoding="utf-8")
    main = by_id[pick["main"]]
    pubs = sorted({by_id[m].get("pub", "") for m in pick["members"]} - {""})
    parts = [tpl, f"\n\n오늘 날짜: {d.year}년 {d.month}월 {d.day}일 (이 기사 보도일: {', '.join(pubs) or '최근'})",
             f"\n[기사 자료] ({pick['rank']}순위)",
             f"유형(type): {pick['type']}", f"분야: {pick['category']}", f"주제: {pick['topic']}",
             f"진로 연계: {'예' if pick.get('career') else '아니오'}",
             f"대표 제목: {main['title']}"]
    for m in pick["members"]:
        c = by_id[m]
        if c["desc"]:
            parts.append(f"- [{c['source']}] 요약: {c['desc']}")
    if body:
        parts.append(f"본문(참고용, 그대로 옮기지 말 것):\n{body}")
    if pick["type"] == "media":
        parts.append("\n[언론사별 제목]")
        for m in pick["members"]:
            parts.append(f"- {by_id[m]['source']}: {by_id[m]['title']}")
    parts.append("\n[영상 후보]")
    if videos:
        for i, v in enumerate(videos):
            parts.append(f"{i}. ({v['channel']}) {v['title']}")
        parts.append('이 기사와 같은 사건을 다룬 영상의 번호를 "video_index"에 넣어라. '
                     '정규 보도를 우선하고, 같은 사건이 아니면 -1. 출력 JSON 맨 바깥에 "video_index"를 추가한다.')
    else:
        parts.append('영상 후보 없음. "video_index": -1 을 출력 JSON 맨 바깥에 추가한다.')
    return "\n".join(parts)


NUM_RE = re.compile(r"\d[\d,.]*")
# 글자 수 상한 (띄어쓰기 포함). 지침(worksheet.md)의 목표보다 5자쯤 여유
LIMITS = {"word": 20, "summary": 35, "five_w": 18, "sentence": 30, "question": 30, "reason": 35}


def all_text(obj) -> str:
    if isinstance(obj, str):
        return obj
    if isinstance(obj, dict):
        return " ".join(all_text(v) for v in obj.values())
    if isinstance(obj, list):
        return " ".join(all_text(v) for v in obj)
    return ""


def check_worksheet(cfg: dict, ws: dict, pick: dict, source_text: str) -> list[str]:
    """문제 목록을 돌려줌. 빈 목록이면 통과."""
    problems = []
    m = ws.get("main") or {}

    def too_long(label: str, s, limit: int):
        if isinstance(s, str) and len(s) > limit:
            problems.append(f"{label}이(가) 너무 김 ({len(s)}자, {limit}자 이내로): {s[:20]}…")

    # 분량 (5·6학년 아침 10~15분 기준) — 지침보다 조금 여유 있게 검사
    if len(m.get("words", [])) != 2:
        problems.append("낱말은 정확히 2개여야 함")
    for w in m.get("words", []):
        if len(w.get("wrong", [])) != 2:
            problems.append(f"낱말 '{w.get('word')}'의 오답 뜻은 2개여야 함")
        for s in [w.get("meaning", "")] + list(w.get("wrong", [])):
            too_long("낱말 뜻 보기", s, LIMITS["word"])
    summ = m.get("summary", [])
    if len(summ) != 3:
        problems.append("요약은 정확히 3문장이어야 함")
    for s in summ:
        too_long("요약 문장", s, LIMITS["summary"])
    fw = m.get("five_w", {})
    for k in ("who", "what", "why"):
        if not fw.get(k):
            problems.append(f"육하원칙 {k} 빈칸 (없으면 '기사에 없음')")
    for k, v in fw.items():
        too_long(f"육하원칙 {k}", v, LIMITS["five_w"])
    fo = m.get("facts_opinions", [])
    if len(fo) != 4 or sorted(x.get("answer") for x in fo) != ["사실", "사실", "의견", "의견"]:
        problems.append("사실 2개·의견 2개, 총 4문장이어야 함")
    for x in fo:
        too_long("사실·의견 문장", x.get("sentence", ""), LIMITS["sentence"])
    car = m.get("career")
    if pick.get("career"):
        if not isinstance(car, dict) or len(car.get("jobs") or []) != 2 or not car.get("question"):
            problems.append("진로 코너(career)는 직업 2개와 발문 1개가 있어야 함")
        else:
            for j in car["jobs"]:
                too_long("진로 직업 이름", j.get("job", ""), 12)
                too_long("진로 하는 일", j.get("does", ""), LIMITS["question"])
            too_long("진로 발문", car.get("question", ""), LIMITS["question"])
    act = m.get("activity", {})
    need = {"useful": ["impact_question", "wonder_question"],
            "debate": ["issue", "side_a", "side_b", "choose_question", "other_side_question"],
            "media": ["feeling_choices", "why_question", "rewrite_question"]}[pick["type"]]
    for k in need:
        if not act.get(k):
            problems.append(f"핵심 활동 '{k}' 없음")
    for k in ("issue", "impact_question", "wonder_question", "choose_question", "other_side_question",
              "why_question", "rewrite_question"):
        too_long(f"발문 {k}", act.get(k, ""), LIMITS["question"])
    for c in act.get("feeling_choices", []):
        too_long("느낌 보기", c, LIMITS["word"])
    if pick["type"] == "debate":
        for side in ("side_a", "side_b"):
            reasons = act.get(side, {}).get("reasons", [])
            if len(reasons) != 1:
                problems.append(f"{side} 이유는 1개여야 함")
            for r in reasons:
                too_long(f"{side} 이유", r, LIMITS["reason"])
    too_long("도전 문항", m.get("challenge", ""), LIMITS["question"] + 15)
    # 학습용 기사: 문단 2~3개, 문단 길이, 배경지식·더 깊이
    art = m.get("article") or {}
    hp = art.get("happened") or []
    if not (isinstance(hp, list) and 1 <= len(hp) <= 3 and all(isinstance(x, str) and x.strip() for x in hp)):
        problems.append("학습용 기사(article.happened) 문단이 1~3개 있어야 함")
    for x in hp if isinstance(hp, list) else []:
        too_long("기사 문단", x, 260)
    too_long("기사 '왜' 문단", art.get("why", ""), 260)
    # 오늘의 낱말이 학습용 기사에 실제로 나오는지 (활용형 '배상하라'처럼 붙어 나와도 인정)
    art_text = " ".join([x for x in hp if isinstance(x, str)] if isinstance(hp, list) else []) + " " + str(art.get("why", "") or "")
    if art_text.strip():
        for w in m.get("words") or []:
            word = str((w or {}).get("word", "")).strip()
            stem = re.sub(r"(하다|되다|하기|적|성)$", "", word) or word
            if word and word not in art_text and stem not in art_text:
                problems.append(f"오늘의 낱말 '{word}'이(가) 학습용 기사에 없음 — 기사 본문(happened나 why)에 '{word}'를 그대로 넣어 다시 쓸 것")
    # 너무 짧은 기사: 원문 자료가 충분한데 요약처럼 짧으면 다시 쓰게 함
    art_len = sum(len(x) for x in hp if isinstance(x, str)) if isinstance(hp, list) else 0
    art_len += len(art.get("why", "") or "")
    if len(source_text or "") >= 1500 and art_len < 450:
        problems.append(f"학습용 기사가 너무 짧음 ({art_len}자) — happened 3문단(문단마다 3~4문장) + why 3~4문장, 합쳐서 500~800자로 다시 쓸 것")
    too_long("배경지식", (art.get("background") or {}).get("text", ""), 120)
    # 중립 검사: 제목·요약·발문에 한쪽으로 기운 표현이 있으면 안 됨 (찬반 이유·의견 문장은 제외)
    neutral_text = all_text([m.get("title", ""), m.get("summary", []), act.get("issue", ""), m.get("article", {}),
                             {k: v for k, v in act.items() if k.endswith("_question")}])
    loaded = [w for w in cfg.get("loaded_words", []) if w in neutral_text]
    if loaded:
        problems.append(f"한쪽으로 기운 표현: {', '.join(loaded)} (제목·요약·발문은 중립적으로)")
    text = all_text(ws)
    hit = [b for b in cfg["banned_words"] if len(b) >= 2 and b in text and b not in ("속보", "단독", "포토", "날씨", "광고")]
    if hit:
        problems.append(f"금지어 포함: {', '.join(hit)}")
    # 지어낸 숫자 검사: 요약·육하원칙에 나온 숫자는 자료에 있어야 함
    src_nums = {n.replace(",", "") for n in NUM_RE.findall(source_text)}
    for n in NUM_RE.findall(all_text([m.get("summary", []), fw, m.get("article", {})])):
        n2 = n.replace(",", "").rstrip(".")
        if len(n2) >= 2 and n2 not in src_nums:
            problems.append(f"자료에 없는 숫자 '{n}' (지어낸 내용일 수 있음)")
    return problems


YO_END = re.compile(r"요[.?!…~)\"'’”]*$")


def tone_problems(ws: dict) -> list[str]:
    """아이가 읽는 문장이 '~요' 체인지 검사 (낱말 뜻·육하원칙·이름 같은 짧은 말은 제외)"""
    m = ws.get("main") or {}
    act = m.get("activity") or {}
    texts = list(m.get("summary", []))
    for x in m.get("facts_opinions", []):
        texts += [x.get("sentence", ""), x.get("reason", "")]
    for side in ("side_a", "side_b"):
        texts += list((act.get(side) or {}).get("reasons", []))
    texts += [v for k, v in act.items() if isinstance(v, str) and (k.endswith("_question") or k == "issue")]
    if m.get("challenge"):
        texts.append(m["challenge"])
    if isinstance(m.get("career"), dict):
        texts += [j.get("does", "") for j in m["career"].get("jobs") or [] if isinstance(j, dict)]
        texts.append(m["career"].get("question", ""))
    art = m.get("article") or {}
    split = lambda para: [x for x in re.split(r"(?<=[.!?])\s+", para.strip()) if x] if isinstance(para, str) and para.strip() else []
    texts += split((art.get("background") or {}).get("text", ""))   # 배경지식 상자만 '~요'
    bad = [t for t in texts if isinstance(t, str) and t.strip() and not YO_END.search(t.strip())]
    out = [f"'~요' 체가 아닌 문장 {len(bad)}개 (모두 '~요'로 끝나게): " + " / ".join(b[:18] for b in bad[:4])] if bad else []
    # 학습용 기사 본문(happened·why)은 실제 기사 말투('~다')
    news = [x for para in list(art.get("happened") or []) + [art.get("why", "")] for x in split(para)]
    yo = [x for x in news if YO_END.search(x.strip()) or re.search(r"((?<!아)니다|니까)[.?!…\"'’”)]*$", x.strip())]
    if yo:
        out.append(f"학습용 기사 본문에 기사체('~다')가 아닌 문장 {len(yo)}개 (happened·why는 '~했다/~이다'로): " + " / ".join(b[:18] for b in yo[:4]))
    return out


def make_worksheet(cfg, pick, by_id, body, videos, d) -> dict:
    prompt = build_worksheet_prompt(pick, by_id, body, videos, d)
    source_text = prompt  # 자료 전체를 숫자 검사 기준으로
    mock = f"worksheet_{pick['type']}.json" if (FIXTURES / f"worksheet_{pick['type']}.json").exists() else "worksheet.json"
    ws = gemini(cfg, prompt, mock, temperature=0.5)
    problems = check_worksheet(cfg, ws, pick, source_text)
    tone = tone_problems(ws)
    serious = [x for x in problems if "너무 김" not in x]   # 글자 수만 조금 넘는 것은 다시 쓰지 않음
    if (serious or tone) and not MOCK and minutes_left() > 8:
        log(f"{pick['rank']}순위 학습지 검사 문제 → 한 번 다시 요청:", problems + tone)
        fix = prompt + "\n\n[이전 출력의 문제점 — 모두 고쳐서 다시 출력]\n- " + "\n- ".join(problems + tone)
        ws2 = gemini(cfg, fix, "worksheet.json", temperature=0.3)
        p2 = check_worksheet(cfg, ws2, pick, source_text)
        if len(p2) <= len(problems):  # 다시 받은 것이 더 나쁘지 않으면 바꿈
            ws, problems = ws2, p2
    ws["_problems"] = problems  # 기록용. 교사 화면에는 alerts(중요한 주의)만 보임
    return ws


# ─────────────────────────── 6. 저장 ───────────────────────────

ALERT_LABELS = ["혐오감을 줄 수 있어요", "민감한 인물이 등장해요", "아이들이 불안해할 수 있어요", "가정마다 생각이 크게 다를 수 있어요"]


def make_alerts(cfg: dict, ws: dict) -> list[dict]:
    """선생님 화면에 띄울 '정말 중요한 주의'만 모음. 글자 수·형식 같은 사소한 검사는 기록에만 남김."""
    out = []
    for a in (ws.get("alerts") or [])[:3]:
        if isinstance(a, dict) and a.get("label") in ALERT_LABELS and a["label"] not in [x["label"] for x in out]:
            out.append({"label": a["label"], "detail": str(a.get("detail", ""))[:40]})
    banned = [p.split(": ", 1)[1] for p in ws.get("_problems", []) if p.startswith("금지어 포함: ")]
    if banned and not any(x["label"] == ALERT_LABELS[0] for x in out):
        out.append({"label": ALERT_LABELS[0], "detail": f"학습지에 '{banned[0]}' 같은 말이 있어요"[:40]})
    return out


def build_item(pick, by_id, ws, videos, cfg=None) -> dict:
    vi = ws.get("video_index", -1)
    video = videos[vi] if isinstance(vi, int) and 0 <= vi < len(videos) else None
    main = dict(ws.get("main", {}))
    if pick["type"] == "media":
        main["headlines"] = [{"source": by_id[m]["source"], "title": by_id[m]["title"],
                              "link": by_id[m]["link"]} for m in pick["members"]]
    if pick.get("career") and isinstance(main.get("career"), dict) and main["career"].get("jobs") and main["career"].get("question"):
        main["career"] = {"jobs": [{"job": str(j.get("job", ""))[:15], "does": str(j.get("does", ""))[:40]}
                                   for j in main["career"]["jobs"][:2] if isinstance(j, dict) and j.get("job")],
                          "question": str(main["career"]["question"])[:40]}
    else:
        main.pop("career", None)   # 진로와 관련 없는 뉴스엔 진로 문항을 넣지 않음
    c = by_id[pick["main"]]
    return {
        **main,
        "rank": pick["rank"], "type": pick["type"], "category": pick["category"], "topic": pick["topic"],
        "reason": pick["reason"], "source": c["source"], "link": c["link"], "original_title": c["title"],
        "member_titles": [by_id[m]["title"] for m in pick["members"]][:6],
        "pub": max((by_id[m].get("pub", "") for m in pick["members"]), default=""),
        "related": [{"source": by_id[m]["source"], "link": by_id[m]["link"]}
                    for m in pick["members"] if m != pick["main"]][:4],
        "video": video,
        "alerts": make_alerts(cfg or {}, ws),           # 선생님 화면에 보이는 주의 (중요한 것만)
        "needs_review": bool(ws.get("_problems")),      # 자동 검사 기록 (화면에는 안 보임)
        "review_notes": ws.get("_problems", []),
    }


def assemble(d: dt.date, items: list[dict]) -> dict:
    return {
        "version": 2,
        "date": d.isoformat(),
        "generated_at": dt.datetime.now(KST).isoformat(timespec="minutes"),
        "hidden": False,
        "sample": MOCK,
        "items": items,
    }


def save(day: dict):
    ARCHIVE.mkdir(parents=True, exist_ok=True)
    txt = json.dumps(day, ensure_ascii=False, indent=1)
    (ARCHIVE / f"{day['date']}.json").write_text(txt, encoding="utf-8")
    (DATA / "today.json").write_text(txt, encoding="utf-8")
    idx_path = DATA / "index.json"
    idx = json.loads(idx_path.read_text(encoding="utf-8")) if idx_path.exists() else []
    idx = [e for e in idx if e["date"] != day["date"]]
    first = day["items"][0]
    idx.insert(0, {"date": day["date"], "title": first.get("title", ""), "topic": first["topic"],
                   "type": first["type"], "category": first["category"], "hidden": day["hidden"],
                   "titles": [it.get("title", "") for it in day["items"]]})
    idx_path.write_text(json.dumps(idx[:120], ensure_ascii=False, indent=1), encoding="utf-8")
    log(f"저장 완료: {day['date']} — " + " / ".join(it.get("title", "") for it in day["items"]))


def set_hidden(date: str, hidden: bool):
    p = ARCHIVE / f"{date}.json"
    if not p.exists():
        raise SystemExit(f"{date} 자료가 없습니다.")
    day = json.loads(p.read_text(encoding="utf-8"))
    day["hidden"] = hidden
    p.write_text(json.dumps(day, ensure_ascii=False, indent=1), encoding="utf-8")
    today = DATA / "today.json"
    if today.exists() and json.loads(today.read_text(encoding="utf-8")).get("date") == date:
        today.write_text(json.dumps(day, ensure_ascii=False, indent=1), encoding="utf-8")
    idx_path = DATA / "index.json"
    if idx_path.exists():
        idx = json.loads(idx_path.read_text(encoding="utf-8"))
        for e in idx:
            if e["date"] == date:
                e["hidden"] = hidden
        idx_path.write_text(json.dumps(idx, ensure_ascii=False, indent=1), encoding="utf-8")
    log(f"{date} {'숨김' if hidden else '다시 보이기'} 완료")


# ─────────────────────────── 실행 ───────────────────────────

def write_run_summary(status: str):
    RUN["status"] = status
    RUN["finished_at"] = dt.datetime.now(KST).isoformat(timespec="minutes")
    try:
        DATA.mkdir(parents=True, exist_ok=True)
        (DATA / "last_run.json").write_text(json.dumps(RUN, ensure_ascii=False, indent=1), encoding="utf-8")
    except Exception:
        pass
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        lines = [f"## 오늘의 시사 실행 결과: {status}", "", "| 피드 | 기사 수 | 비고 |", "|---|---|---|"]
        for f in RUN["feeds"]:
            lines.append(f"| {f['source']}{' (구글)' if f['via'] == 'google' else ''} | {f['count']} | {f.get('error', '')} |")
        for n in RUN.get("notes", []):
            lines.append(f"\n- {n}")
        with open(path, "a", encoding="utf-8") as fp:
            fp.write("\n".join(lines) + "\n")


def main():
    if "--hide" in sys.argv or "--unhide" in sys.argv:
        return run()
    try:
        run()
        if RUN.get("status_override") != "건너뜀(이미 있음)":   # 예비 실행이 아침 기록을 덮어쓰지 않게
            write_run_summary(RUN.get("status_override", "성공"))
    except BaseException as e:
        RUN["notes"].append(f"오류: {e}")
        write_run_summary("실패")
        raise


def run():
    global MOCK
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--mock", action="store_true")
    ap.add_argument("--hide")
    ap.add_argument("--unhide")
    ap.add_argument("--date")
    a = ap.parse_args()
    MOCK = a.mock
    if a.hide:
        return set_hidden(a.hide, True)
    if a.unhide:
        return set_hidden(a.unhide, False)

    cfg = load_config()
    d = dt.date.fromisoformat(a.date) if a.date else today_kst()
    reason = should_skip(cfg, d)
    if reason and not a.force:
        log(f"{d} 은(는) {reason}이라 건너뜁니다.")
        RUN["status_override"] = f"건너뜀({reason})"
        return

    # 예비 실행: 오늘 것이 이미 만들어져 있으면 아무것도 쓰지 않고 끝 (--force면 다시 만듦)
    if not a.force and not MOCK:
        try:
            if json.loads((DATA / "today.json").read_text(encoding="utf-8")).get("date") == d.isoformat():
                log(f"{d} 학습지가 이미 있어서 건너뜁니다. (예비 실행)")
                RUN["status_override"] = "건너뜀(이미 있음)"
                return
        except (OSError, ValueError):
            pass

    cands = apply_banned(cfg, fetch_candidates(cfg))
    if len(cands) < 5:
        raise SystemExit("후보 기사가 너무 적습니다. 피드 주소를 확인하세요. (어제 학습지가 그대로 보입니다)")
    by_id = {c["id"]: c for c in cands}

    pool = validate_picks(cfg, gemini(cfg, build_select_prompt(cfg, cands), "select.json"), cands,
                          limit=cfg.get("pool_size", 10), cat_max=3)
    if not pool:
        raise SystemExit("선정 결과가 비었습니다. (어제 학습지가 그대로 보입니다)")
    # 후보 10개 모두 영상을 먼저 찾아보고, 영상이 있는 뉴스를 앞으로
    vids = {}
    for p in pool:
        vids[id(p)] = find_videos(cfg, p, by_id)
    has = lambda p: any(v.get("match", 0) >= MATCH_MIN for v in vids[id(p)])
    ordered = [p for p in pool if has(p)] + [p for p in pool if not has(p)]
    picks, cat_count = [], {}
    for p in ordered:
        if cat_count.get(p["category"], 0) >= 2:
            continue
        cat_count[p["category"]] = cat_count.get(p["category"], 0) + 1
        picks.append(p)
        if len(picks) == 5:
            break
    # 진로 뉴스는 하루 1개 정도: 첫 번째만 진로로 두고, 하나도 없으면 영상 있는 진로 뉴스로 5순위를 바꿈
    car = [p for p in picks if p.get("career")]
    for p in car[1:]:
        p["career"] = False
    if not car and len(picks) == 5:
        last = picks[-1]
        for p in ordered:
            if p in picks or not p.get("career") or not has(p):
                continue
            n = sum(1 for q in picks[:-1] if q["category"] == p["category"])
            if n < 2:
                picks[-1] = p
                log(f"진로 뉴스를 넣으려고 5순위를 바꿈: {by_id[last['main']]['title']} → {by_id[p['main']]['title']}")
                break
    for i, p in enumerate(picks):
        p["rank"] = i + 1
    log(f"후보 {len(pool)}개 중 영상 있는 뉴스 {sum(has(p) for p in pool)}개 → 최종 {len(picks)}개")
    for p in picks:
        log(f"{p['rank']}순위 [{p['type']}/{p['category']}] {by_id[p['main']]['title']}")
    RUN["picks"] = [{"rank": p["rank"], "type": p["type"], "source": by_id[p["main"]]["source"],
                     "title": by_id[p["main"]]["title"]} for p in picks]

    items, RUN["items"] = [], []
    for p in picks:
        if items and minutes_left() < 4:   # 시간이 모자라면 만든 것까지만 저장
            log(f"시간이 모자라 {p['rank']}순위부터는 건너뛰고, 만든 {len(items)}개를 먼저 올립니다.")
            RUN["notes"].append(f"시간 부족으로 {len(items)}개만 만듦")
            break
        body = gather_body(p, by_id)
        videos = vids[id(p)]
        try:
            ws = make_worksheet(cfg, p, by_id, body, videos, d)
        except Exception as e:  # 한 순위가 실패해도 나머지는 살림
            log(f"{p['rank']}순위 학습지 실패: {e}")
            RUN["items"].append({"rank": p["rank"], "error": str(e)[:120]})
            continue
        item = build_item(p, by_id, ws, videos, cfg)
        items.append(item)
        RUN["items"].append({"rank": p["rank"], "body_chars": len(body), "video_candidates": len(videos),
                             "video": bool(item["video"]), "problems": ws["_problems"],
                             "alerts": [a["label"] for a in item["alerts"]]})
        if ws["_problems"]:
            log(f"{p['rank']}순위 검사에서 남은 문제(기록만, 화면에는 안 보임):", ws["_problems"])
        if not MOCK:
            time.sleep(5)  # 무료 등급 분당 호출 제한 여유
    if not items:
        raise SystemExit("학습지를 하나도 만들지 못했습니다. (어제 학습지가 그대로 보입니다)")
    for i, it in enumerate(items):  # 실패한 순위가 있으면 순위를 당김
        it["rank"] = i + 1
    save(assemble(d, items))


if __name__ == "__main__":
    main()
