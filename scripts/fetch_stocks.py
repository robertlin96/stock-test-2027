#!/usr/bin/env python3
"""
股票測試2027 — 台股海龜交易法資料抓取、突破掃描與回測評分腳本
零第三方套件依賴（僅使用 Python 標準庫），適合本地與 GitHub Actions 自動排程執行。
"""

from __future__ import annotations

import concurrent.futures
import datetime as dt
import json
import math
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
WATCHLIST_PATH = ROOT_DIR / "data" / "watchlist.json"
OUTPUT_PATH = ROOT_DIR / "data" / "stocks.json"

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)

# Taiwan stock transaction costs (buy fee, sell fee, sell tax)
BUY_FEE_RATE = 0.001425
SELL_FEE_RATE = 0.001425
SELL_TAX_STOCK = 0.003
SELL_TAX_ETF = 0.001


def fetch_yahoo_chart(symbol: str, range_str: str = "2y") -> list[dict[str, Any]]:
    """Fetch daily OHLCV bars from Yahoo Finance v8 chart API."""
    encoded = urllib.parse.quote(symbol)
    hosts = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"]
    last_err: Exception | None = None

    for attempt in range(3):
        host = hosts[attempt % len(hosts)]
        url = (
            f"https://{host}/v8/finance/chart/{encoded}"
            f"?range={range_str}&interval=1d&includePrePost=false&events=div%2Csplits"
        )
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": USER_AGENT,
                "Accept": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
            result_list = payload.get("chart", {}).get("result")
            if not result_list:
                return []
            result = result_list[0]
            timestamps = result.get("timestamp") or []
            quote = (result.get("indicators", {}).get("quote") or [{}])[0]
            opens = quote.get("open") or []
            highs = quote.get("high") or []
            lows = quote.get("low") or []
            closes = quote.get("close") or []
            volumes = quote.get("volume") or []

            # Deduplicate by Taiwan local date (UTC+8) keeping latest bar per date
            by_date: dict[str, dict[str, Any]] = {}
            tz_tw = dt.timezone(dt.timedelta(hours=8))
            for i, ts in enumerate(timestamps):
                if i >= len(closes):
                    break
                o = opens[i] if i < len(opens) else None
                h = highs[i] if i < len(highs) else None
                l = lows[i] if i < len(lows) else None
                c = closes[i] if i < len(closes) else None
                v = volumes[i] if i < len(volumes) else 0
                if None in (o, h, l, c) or c <= 0 or h <= 0 or l <= 0:
                    continue
                date_str = dt.datetime.fromtimestamp(ts, tz=tz_tw).strftime("%Y-%m-%d")
                by_date[date_str] = {
                    "date": date_str,
                    "open": round(float(o), 2),
                    "high": round(float(h), 2),
                    "low": round(float(l), 2),
                    "close": round(float(c), 2),
                    "volume": int(v or 0),
                }
            bars = [by_date[k] for k in sorted(by_date.keys())]
            return bars
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, ValueError) as exc:
            last_err = exc
            time.sleep(0.5 * (attempt + 1))

    if last_err:
        print(f"[WARN] Failed {symbol}: {last_err}", file=sys.stderr)
    return []


def compute_indicators(bars: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Compute Turtle N (20-day ATR) and prior Donchian Channels without lookahead."""
    enriched: list[dict[str, Any]] = []
    tr_list: list[float] = []
    n_val: float | None = None

    for i, bar in enumerate(bars):
        h = bar["high"]
        l = bar["low"]
        c = bar["close"]
        if i == 0:
            tr = h - l
        else:
            prev_c = bars[i - 1]["close"]
            tr = max(h - l, abs(h - prev_c), abs(l - prev_c))
        tr_list.append(tr)

        if i == 19:
            n_val = sum(tr_list[:20]) / 20.0
        elif i > 19 and n_val is not None:
            # Original Turtle smoothing formula: N = (19 * PDN + TR) / 20
            n_val = (19.0 * n_val + tr) / 20.0

        high20 = max(b["high"] for b in bars[i - 20 : i]) if i >= 20 else None
        low10 = min(b["low"] for b in bars[i - 10 : i]) if i >= 10 else None
        high55 = max(b["high"] for b in bars[i - 55 : i]) if i >= 55 else None
        low20 = min(b["low"] for b in bars[i - 20 : i]) if i >= 20 else None

        enriched.append(
            {
                **bar,
                "tr": round(tr, 4),
                "n": round(n_val, 4) if n_val is not None else None,
                "high20": round(high20, 2) if high20 is not None else None,
                "low10": round(low10, 2) if low10 is not None else None,
                "high55": round(high55, 2) if high55 is not None else None,
                "low20": round(low20, 2) if low20 is not None else None,
            }
        )
    return enriched


def run_turtle_backtest(
    enriched: list[dict[str, Any]],
    is_etf: bool = False,
    initial_capital: float = 1_000_000.0,
    risk_pct: float = 0.01,
    max_units: int = 4,
) -> dict[str, Any]:
    """
    Backtest Turtle System 1 (Long-only for Taiwan stocks):
    - Entry: Close breaks above prior 20-day high
    - Pyramiding: Add 1 unit each time close >= last_entry + 0.5 * entry_N (up to 4 units)
    - Hard Stop: Low <= latest_entry - 2 * entry_N (moves up with each pyramid)
    - Trend Exit: Close < prior 10-day low
    """
    sell_tax = SELL_TAX_ETF if is_etf else SELL_TAX_STOCK
    start_idx = 55
    if len(enriched) <= start_idx + 10:
        return {
            "totalReturnPct": 0.0,
            "buyHoldReturnPct": 0.0,
            "winRatePct": 0.0,
            "profitFactor": 0.0,
            "avgWinLossRatio": 0.0,
            "maxDrawdownPct": 0.0,
            "tradeCount": 0,
            "suitabilityScore": 0,
            "grade": "C",
            "verdict": "歷史資料不足，暫無法評估海龜適合度。",
        }

    cash = initial_capital
    units: list[dict[str, float]] = []  # each: {"shares": float, "price": float, "cost": float}
    last_entry_price = 0.0
    entry_n = 0.0
    stop_price = 0.0
    trade_pnls: list[float] = []
    equity_curve: list[float] = []

    first_price = enriched[start_idx]["close"]
    last_price = enriched[-1]["close"]
    buy_hold_pct = ((last_price - first_price) / first_price) * 100.0

    for i in range(start_idx, len(enriched)):
        bar = enriched[i]
        c = bar["close"]
        l = bar["low"]
        n = bar["n"]
        high20 = bar["high20"]
        low10 = bar["low10"]
        if n is None or n <= 0 or high20 is None or low10 is None:
            continue

        # 1. Check exits if holding
        if units:
            exit_price: float | None = None
            if l <= stop_price:
                # Hard 2N stop triggered
                exit_price = min(bar["open"], stop_price) if bar["open"] <= stop_price else stop_price
            elif c < low10:
                # 10-day low trend exit
                exit_price = c

            if exit_price is not None:
                total_shares = sum(u["shares"] for u in units)
                total_cost = sum(u["cost"] for u in units)
                gross = total_shares * exit_price
                net = gross * (1.0 - SELL_FEE_RATE - sell_tax)
                cash += net
                trade_pnls.append(net - total_cost)
                units = []
                last_entry_price = 0.0
                entry_n = 0.0
                stop_price = 0.0

        # 2. Check pyramiding if still holding
        if units and len(units) < max_units:
            next_add_price = last_entry_price + 0.5 * entry_n
            if c >= next_add_price:
                equity = cash + sum(u["shares"] * c for u in units)
                unit_shares = int((equity * risk_pct) / max(n, 0.01))
                max_affordable = int(cash / (c * (1.0 + BUY_FEE_RATE)))
                shares = min(unit_shares, max_affordable)
                if shares >= 10:
                    cost = shares * c * (1.0 + BUY_FEE_RATE)
                    cash -= cost
                    units.append({"shares": float(shares), "price": c, "cost": cost})
                    last_entry_price = c
                    stop_price = max(stop_price, last_entry_price - 2.0 * entry_n)

        # 3. Check fresh entry if flat
        if not units and c > high20:
            equity = cash
            unit_shares = int((equity * risk_pct) / max(n, 0.01))
            max_affordable = int(cash / (c * (1.0 + BUY_FEE_RATE)))
            shares = min(unit_shares, max_affordable)
            if shares >= 10:
                cost = shares * c * (1.0 + BUY_FEE_RATE)
                cash -= cost
                units.append({"shares": float(shares), "price": c, "cost": cost})
                last_entry_price = c
                entry_n = n
                stop_price = last_entry_price - 2.0 * entry_n

        mark_equity = cash + sum(u["shares"] * c for u in units)
        equity_curve.append(mark_equity)

    # Mark-to-market final open position for total return
    final_equity = equity_curve[-1] if equity_curve else initial_capital
    total_return_pct = ((final_equity - initial_capital) / initial_capital) * 100.0

    # Max drawdown
    peak = initial_capital
    max_dd = 0.0
    for eq in equity_curve:
        if eq > peak:
            peak = eq
        dd = (peak - eq) / peak * 100.0
        if dd > max_dd:
            max_dd = dd

    # Trade stats (include open trade unrealized PnL if currently holding for realism)
    closed_pnls = list(trade_pnls)
    if units:
        total_shares = sum(u["shares"] for u in units)
        total_cost = sum(u["cost"] for u in units)
        est_net = total_shares * last_price * (1.0 - SELL_FEE_RATE - sell_tax)
        closed_pnls.append(est_net - total_cost)

    wins = [p for p in closed_pnls if p > 0]
    losses = [abs(p) for p in closed_pnls if p <= 0]
    trade_count = len(closed_pnls)
    win_rate_pct = (len(wins) / trade_count * 100.0) if trade_count else 0.0
    gross_win = sum(wins)
    gross_loss = sum(losses)
    if gross_loss > 0:
        profit_factor = gross_win / gross_loss
    elif gross_win > 0:
        profit_factor = 3.5
    else:
        profit_factor = 0.0

    avg_win = (gross_win / len(wins)) if wins else 0.0
    avg_loss = (gross_loss / len(losses)) if losses else 0.0
    avg_wl_ratio = (avg_win / avg_loss) if avg_loss > 0 else (2.5 if avg_win > 0 else 0.0)

    # Average 20-day daily turnover (TWD) for liquidity score
    recent_20 = enriched[-20:]
    avg_turnover_twd = sum(b["close"] * b["volume"] for b in recent_20) / max(len(recent_20), 1)

    # Suitability Score (0 - 100)
    score = 0.0
    # Profit Factor (max 35 pts)
    score += min(35.0, max(0.0, (profit_factor - 0.5) / 2.0 * 35.0))
    # Total Return (max 25 pts)
    score += min(25.0, max(0.0, (total_return_pct + 5.0) / 40.0 * 25.0))
    # Avg Win/Loss Ratio (max 15 pts)
    score += min(15.0, max(0.0, avg_wl_ratio / 2.5 * 15.0))
    # Drawdown control (max 15 pts: <10% gets full, >30% gets 0)
    score += min(15.0, max(0.0, (30.0 - max_dd) / 20.0 * 15.0))
    # Liquidity (max 10 pts: >= 100M TWD/day gets full)
    liq_ratio = min(1.0, avg_turnover_twd / 100_000_000.0)
    score += liq_ratio * 10.0

    if trade_count < 2:
        score = min(score, 50.0)

    score_int = int(round(max(0.0, min(100.0, score))))

    if score_int >= 75 and profit_factor >= 1.5:
        grade = "S"
        verdict = f"高度適合海龜法！趨勢波段清晰，獲利因子 {profit_factor:.2f}、回測報酬 {total_return_pct:+.1f}%。"
    elif score_int >= 58 and profit_factor >= 1.15:
        grade = "A"
        verdict = f"適合海龜法追蹤。盈虧比 {avg_wl_ratio:.2f}，搭配嚴格 2N 停損可掌握波段。"
    elif score_int >= 42:
        grade = "B"
        verdict = f"中等適合。歷史偶有假突破洗盤（最大回撤 {max_dd:.1f}%），建議搭配量能過濾。"
    else:
        grade = "C"
        verdict = f"較不適合海龜法。盤整或雙巴機率高（獲利因子 {profit_factor:.2f}），操作宜保守。"

    return {
        "totalReturnPct": round(total_return_pct, 2),
        "buyHoldReturnPct": round(buy_hold_pct, 2),
        "winRatePct": round(win_rate_pct, 1),
        "profitFactor": round(min(profit_factor, 9.99), 2),
        "avgWinLossRatio": round(min(avg_wl_ratio, 9.99), 2),
        "maxDrawdownPct": round(max_dd, 2),
        "tradeCount": trade_count,
        "avgTurnoverM": round(avg_turnover_twd / 1_000_000.0, 1),
        "suitabilityScore": score_int,
        "grade": grade,
        "verdict": verdict,
    }


def analyze_stock(item: dict[str, str]) -> dict[str, Any] | None:
    code = item["code"]
    market = item.get("market", "TW")
    symbol = f"{code}.{market}"
    bars = fetch_yahoo_chart(symbol, range_str="2y")
    if len(bars) < 30 and market == "TW":
        # Try OTC (.TWO) fallback if TW failed
        symbol = f"{code}.TWO"
        bars = fetch_yahoo_chart(symbol, range_str="2y")
    if len(bars) < 30:
        return None

    enriched = compute_indicators(bars)
    latest = enriched[-1]
    prev = enriched[-2]
    is_etf = item.get("sector") == "ETF" or code.startswith("00")

    close = latest["close"]
    prev_close = prev["close"]
    change = round(close - prev_close, 2)
    change_pct = round((change / prev_close) * 100.0, 2) if prev_close else 0.0

    high20 = latest["high20"] or close
    low10 = latest["low10"] or close
    high55 = latest["high55"] or high20
    low20 = latest["low20"] or low10
    n_val = latest["n"] or max(latest["tr"], 0.1)

    # Breakout & proximity metrics
    is_20d_breakout_close = close > high20
    is_20d_high_intraday = latest["high"] >= high20
    is_55d_breakout_close = close > high55
    is_below_10d_low = close < low10
    dist_to_high20_pct = round(((close - high20) / high20) * 100.0, 2) if high20 else 0.0
    dist_to_low10_pct = round(((close - low10) / low10) * 100.0, 2) if low10 else 0.0

    # 20-day average volume & volume ratio
    recent_vols = [b["volume"] for b in enriched[-21:-1]]
    avg_vol20 = sum(recent_vols) / max(len(recent_vols), 1)
    vol_ratio = round(latest["volume"] / avg_vol20, 2) if avg_vol20 > 0 else 1.0

    # Determine Turtle status tag
    if is_55d_breakout_close:
        signal_code = "BREAKOUT_55"
        signal_label = "突破55日新高 (系統二)"
    elif is_20d_breakout_close:
        signal_code = "BREAKOUT_20"
        signal_label = "收盤突破20日新高"
    elif is_20d_high_intraday:
        signal_code = "TOUCH_20"
        signal_label = "盤中創20日新高"
    elif -3.0 <= dist_to_high20_pct <= 0.0:
        signal_code = "NEAR_20"
        signal_label = "接近20日高點"
    elif is_below_10d_low:
        signal_code = "BELOW_10"
        signal_label = "跌破10日低點"
    else:
        signal_code = "NEUTRAL"
        signal_label = "通道區間震盪"

    backtest = run_turtle_backtest(enriched, is_etf=is_etf)

    # Compact recent 65 bars for frontend charting
    history = [
        [
            b["date"],
            b["open"],
            b["high"],
            b["low"],
            b["close"],
            b["high20"],
            b["low10"],
        ]
        for b in enriched[-65:]
    ]

    return {
        "code": code,
        "symbol": symbol,
        "name": item["name"],
        "sector": item.get("sector", "其他"),
        "isEtf": is_etf,
        "date": latest["date"],
        "open": latest["open"],
        "high": latest["high"],
        "low": latest["low"],
        "close": close,
        "prevClose": prev_close,
        "change": change,
        "changePct": change_pct,
        "volume": latest["volume"],
        "volumeLots": round(latest["volume"] / 1000.0, 1),
        "volRatio": vol_ratio,
        "n": round(n_val, 2),
        "nPct": round((n_val / close) * 100.0, 2) if close else 0.0,
        "high20": round(high20, 2),
        "low10": round(low10, 2),
        "high55": round(high55, 2),
        "low20": round(low20, 2),
        "stop2N": round(max(0.01, close - 2.0 * n_val), 2),
        "add1Price": round(close + 0.5 * n_val, 2),
        "is20dBreakout": is_20d_breakout_close or is_20d_high_intraday,
        "is20dBreakoutClose": is_20d_breakout_close,
        "is55dBreakout": is_55d_breakout_close,
        "isNear20": -3.0 <= dist_to_high20_pct <= 0.0 and not (is_20d_breakout_close or is_20d_high_intraday),
        "isBelow10Low": is_below_10d_low,
        "distToHigh20Pct": dist_to_high20_pct,
        "distToLow10Pct": dist_to_low10_pct,
        "signalCode": signal_code,
        "signalLabel": signal_label,
        "backtest": backtest,
        "history": history,
    }


def send_optional_notifications(summary: dict[str, Any], stocks: list[dict[str, Any]]) -> None:
    """Optionally push daily 20-day breakout summary to Discord or Telegram if configured."""
    breakouts = [s for s in stocks if s["is20dBreakout"]]
    near_list = [s for s in stocks if s["isNear20"]][:8]

    lines = [
        f"🐢 **股票測試2027 — 台股海龜法收盤雷達 ({summary['latestMarketDate']})**",
        f"掃描標的：{summary['totalStocks']} 檔｜突破20日新高：{len(breakouts)} 檔｜接近突破：{summary['near20Count']} 檔",
        "",
    ]
    if breakouts:
        lines.append("🔥 **今日突破／創 20 日新高：**")
        for s in breakouts[:15]:
            lines.append(
                f"• {s['code']} {s['name']} 收 {s['close']} ({s['changePct']:+.2f}%)｜"
                f"20日高 {s['high20']}｜N={s['n']}｜適合度 {s['backtest']['grade']}"
            )
    else:
        lines.append("今日無標的突破 20 日新高。")

    if near_list:
        lines.append("")
        lines.append("👀 **距 20 日高點 ≤ 3%（觀察名單）：**")
        for s in near_list:
            lines.append(
                f"• {s['code']} {s['name']} 收 {s['close']}（距高點 {s['distToHigh20Pct']:+.2f}%，適合度 {s['backtest']['grade']}）"
            )

    message = "\n".join(lines)

    discord_url = os.environ.get("DISCORD_WEBHOOK_URL", "").strip()
    if discord_url:
        try:
            body = json.dumps({"content": message[:1950]}).encode("utf-8")
            req = urllib.request.Request(
                discord_url,
                data=body,
                headers={"Content-Type": "application/json", "User-Agent": USER_AGENT},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=10):
                print("[INFO] Sent Discord notification.")
        except Exception as exc:
            print(f"[WARN] Discord notification failed: {exc}", file=sys.stderr)

    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    if tg_token and tg_chat:
        try:
            tg_url = f"https://api.telegram.org/bot{tg_token}/sendMessage"
            body = json.dumps(
                {"chat_id": tg_chat, "text": message.replace("**", "")[:4000]}
            ).encode("utf-8")
            req = urllib.request.Request(
                tg_url,
                data=body,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=10):
                print("[INFO] Sent Telegram notification.")
        except Exception as exc:
            print(f"[WARN] Telegram notification failed: {exc}", file=sys.stderr)


def main() -> int:
    watchlist = json.loads(WATCHLIST_PATH.read_text(encoding="utf-8"))
    print(f"[INFO] Fetching {len(watchlist)} Taiwan stocks...")

    results: list[dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as executor:
        futures = [executor.submit(analyze_stock, item) for item in watchlist]
        for future in concurrent.futures.as_completed(futures):
            res = future.result()
            if res is not None:
                results.append(res)

    if not results:
        print("[ERROR] No stock data fetched.", file=sys.stderr)
        return 1

    # Sort: breakouts first, then nearest to 20d high, then suitability score
    signal_priority = {
        "BREAKOUT_55": 0,
        "BREAKOUT_20": 1,
        "TOUCH_20": 2,
        "NEAR_20": 3,
        "NEUTRAL": 4,
        "BELOW_10": 5,
    }
    results.sort(
        key=lambda s: (
            signal_priority.get(s["signalCode"], 9),
            -s["backtest"]["suitabilityScore"],
            -s["distToHigh20Pct"],
        )
    )

    tz_tw = dt.timezone(dt.timedelta(hours=8))
    now_tw = dt.datetime.now(tz=tz_tw)
    latest_date = max(s["date"] for s in results)

    summary = {
        "updatedAt": now_tw.strftime("%Y-%m-%d %H:%M:%S CST"),
        "latestMarketDate": latest_date,
        "totalStocks": len(results),
        "breakout20Count": sum(1 for s in results if s["is20dBreakout"]),
        "breakout55Count": sum(1 for s in results if s["is55dBreakout"]),
        "near20Count": sum(1 for s in results if s["isNear20"]),
        "below10Count": sum(1 for s in results if s["isBelow10Low"]),
        "topGradeCount": sum(1 for s in results if s["backtest"]["grade"] in ("S", "A")),
    }

    payload = {
        "meta": summary,
        "stocks": results,
    }

    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    print(
        f"[OK] Saved {len(results)} stocks to {OUTPUT_PATH} "
        f"(Market Date: {latest_date}, 20D Breakouts: {summary['breakout20Count']})"
    )

    send_optional_notifications(summary, results)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
