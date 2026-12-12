from koddi.agents.prompts import POLICY_NOTES, policy_note, visual_prompt


def test_answer_blocks_prompt_has_openui_catalog_and_calculator():
    text = visual_prompt()
    assert "<openui>" in text and "</openui>" in text
    # каталог приходит с сайта, без него модель не знает сигнатур компонентов
    assert "Compare(" in text and "Stats(" in text and "FollowUpBlock(" in text
    assert "dokky-view" in text and "dv-calc" in text


def test_full_profile_tells_model_not_to_ask_in_text():
    assert set(POLICY_NOTES) >= {"full", "trusted", "ask", "read-only"}
    assert "never ask" in policy_note("full").lower()


def test_small_window_keeps_only_the_calculator():
    text = visual_prompt(small_window=True)
    assert "dokky-view" in text and "<openui>" not in text
    assert len(text) < len(visual_prompt()) // 4
