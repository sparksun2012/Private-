from __future__ import annotations

import re
from typing import Any


def _norm_choice_list(val: Any) -> list[str]:
    if isinstance(val, list):
        items = [str(v).strip().upper() for v in val if str(v).strip()]
    elif isinstance(val, str):
        items = re.findall(r"[A-F]", val.upper()) or ([val.strip().upper()] if val.strip() else [])
    else:
        items = []
    return sorted(set(items))


def _norm_text(s: str) -> str:
    return re.sub(r"\s+", "", s.strip().lower())


def grade_objective_question(
    q_type: str,
    standard_answer: Any,
    user_answer: Any,
    max_score: float = 1.0,
) -> tuple[bool, float]:
    """判定客观题（单选/多选/不定项/判断/填空），返回 (是否全对, 得分)。"""
    if q_type in ("single", "judge"):
        std = _norm_choice_list(standard_answer)
        usr = _norm_choice_list(user_answer)
        ok = bool(std and std == usr)
        return ok, (max_score if ok else 0.0)

    if q_type in ("multiple", "indefinite"):
        std_set = set(_norm_choice_list(standard_answer))
        usr_set = set(_norm_choice_list(user_answer))
        if not std_set or not usr_set:
            return False, 0.0
        if std_set == usr_set:
            return True, max_score
        # 不定项与多选题：少选且无错选给一半分，错选不得分
        if usr_set.issubset(std_set):
            return False, round(max_score * 0.5, 1)
        return False, 0.0

    if q_type == "fill":
        std_list = standard_answer if isinstance(standard_answer, list) else [str(standard_answer)]
        usr_str = user_answer[0] if isinstance(user_answer, list) and user_answer else str(user_answer or "")
        norm_usr = _norm_text(usr_str)
        if not norm_usr:
            return False, 0.0
        for candidate in std_list:
            if _norm_text(str(candidate)) == norm_usr:
                return True, max_score
        return False, 0.0

    return False, 0.0
