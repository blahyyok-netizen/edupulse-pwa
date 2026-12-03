#!/usr/bin/env python3
"""Розклад коледжу в терміналі (Termux-friendly, тільки stdlib).

Використання:
  python schedule.py [ГРУПА] [ДАТА]
  python schedule.py К-12            # завтра
  python schedule.py К-12 2026-12-04 # конкретна дата (РРРР-ММ-ДД)
"""
import sys
import json
import datetime
import urllib.parse
import urllib.request

BASE = "https://edupulse-pwa.olehnana1236.workers.dev"


def main():
    group = sys.argv[1] if len(sys.argv) > 1 else "К-12"
    if len(sys.argv) > 2:
        date = sys.argv[2]
    else:
        date = (datetime.date.today() + datetime.timedelta(days=1)).isoformat()
    url = BASE + "/api/schedule?group=" + urllib.parse.quote(group) + "&date=" + date
    try:
        req = urllib.request.Request(url, headers={"user-agent": "termux-schedule/1.0"})
        with urllib.request.urlopen(req, timeout=20) as res:
            data = json.loads(res.read().decode("utf-8"))
    except Exception as e:
        print("Немає звʼязку з сервером: " + str(e))
        return 1
    sched = data.get("schedule") if isinstance(data, dict) else None
    if not sched:
        print(group + " · " + date + ": пар немає (" + str(data.get("message", "") if isinstance(data, dict) else "") + ")")
        return 0
    sched = sorted(sched, key=lambda p: p.get("pairNumber") or 0)
    print(group + " · " + date)
    for i, p in enumerate(sched):
        n = p.get("pairNumber") or (i + 1)
        t = str(p.get("time") or "").replace("-", "–")
        line = str(n) + " · " + t + " · " + str(p.get("subject") or "—")
        if p.get("isReplacement"):
            line += " [заміна]"
        meta = []
        if str(p.get("teacher") or "").strip(" -—–."): 
            meta.append(str(p.get("teacher")))
        if str(p.get("room") or "").strip(" -—–."): 
            meta.append("ауд. " + str(p.get("room")))
        print(line)
        print("   " + (" · ".join(meta) if meta else "Кабінет не уточнено"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
