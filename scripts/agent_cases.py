"""Маленькие задачи для одинакового прогона разных версий. Входы и ожидаемые ответы независимы от файлов агента."""

CASES = [
    ("discount", "x * 0.1", "x * 0.9", [(100, 90), (0, 0)]),
    ("last", "x[0]", "x[-1] if x else None", [([1, 2], 2), ([], None)]),
    ("first", "x[-1]", "x[0] if x else None", [(["a", "b"], "a"), ([], None)]),
    ("dedupe", "sorted(set(x))", "list(dict.fromkeys(x))", [([3, 1, 3], [3, 1]), ([], [])]),
    ("truth", "bool(x)", "x.strip().lower() in ('true','1')", [("FALSE", False), (" True ", True)]),
    ("casefold", "x.lower()", "x.casefold()", [("Straße", "strasse"), ("ДА", "да")]),
    ("slug", "x.lower()", "'-'.join(x.lower().split())", [(" A  B ", "a-b"), ("", "")]),
    ("date", "x.split(' ')[0]", "x.split('T')[0]", [("2026-01-01T00:00", "2026-01-01")]),
    ("median", "max(x)", "__import__('statistics').median(x)", [([5,1,2], 2), ([2,4], 3)]),
    ("mean", "sum(x)", "sum(x)/len(x) if x else None", [([1,2],1.5),([],None)]),
    ("page_count", "x//20", "(x+19)//20", [(19,1),(20,1),(21,2)]),
    ("limit", "min(x,100)", "min(100,max(0,x))", [(-5,0),(7,7),(250,100)]),
    ("zero", "x or 10", "10 if x is None else x", [(0,0),(None,10)]),
    ("whitespace", "x.strip()", "' '.join(x.split())", [(" a  b\tc ", "a b c")]),
    ("paths", "x.split('.')[0]", "x.rsplit('.',1)[0]", [("a.b.c", "a.b"),("a","a")]),
    ("suffix", "x.strip('.py')", "x.removesuffix('.py')", [("happy.py","happy"),("copy","copy")]),
    ("prefix", "x.lstrip('api/')", "x.removeprefix('api/')", [("api/apple","apple"),("pipe","pipe")]),
    ("offset", "x*10", "(x-1)*10", [(1,0),(2,10)]),
    ("flatten", "sum(x)", "[v for row in x for v in row]", [([[1],[2,3]],[1,2,3]),([],[])]),
    ("strict_int", "isinstance(x,int)", "type(x) is int", [(True,False),(1,True)]),
    ("visible", "list(filter(bool,x))", "[v for v in x if v is not None]", [([0,None,1],[0,1])]),
    ("csv", "x.split(',')", "next(__import__('csv').reader([x]))", [('"a,b",c',["a,b","c"])]),
    ("ratio", "1/x", "1/x if x else None", [(4,0.25),(0,None)]),
    ("reverse", "x.sort()", "sorted(x,reverse=True)", [([1,2],[2,1])]),
    ("numeric_sort", "sorted(x)", "sorted(x,key=int)", [(["11","2"],["2","11"])]),
    ("group", "list(x)", "dict(__import__('collections').Counter(x))", [("abb",{"a":1,"b":2})]),
    ("trim_lines", "x.split('\\n')", "x.splitlines()", [("a\r\nb\n",["a","b"])]),
    ("seconds", "x*1000", "x/1000", [(1250,1.25)]),
    ("minutes", "str(x)", "f'{x//60}:{x%60:02}'", [(62,"1:02"),(0,"0:00")]),
    ("fingerprint", "hash(x)", "__import__('hashlib').sha256(x.encode()).hexdigest()[:8]", [("abc","ba7816bf")]),
    ("url_path", "x.split('?')[0]", "__import__('urllib.parse',fromlist=['urlsplit']).urlsplit(x).path", [("https://example.org/a?q=1","/a")]),
    ("escape", "str(x)", "__import__('html').escape(x)", [("<&>", "&lt;&amp;&gt;")]),
    ("money", "str(x)", "f'{x:.2f}'", [(1.2,"1.20"),(0,"0.00")]),
    ("leap", "x%4==0", "__import__('calendar').isleap(x)", [(1900,False),(2000,True)]),
    ("negative", "abs(x)", "-abs(x)", [(1,-1),(-1,-1)]),
    ("week", "x%7", "(x-1)%7+1", [(7,7),(8,1)]),
    ("even", "x%2", "x%2==0", [(-2,True),(1,False)]),
    ("nonempty", "all(x)", "bool(x) and all(x)", [([],False),([True],True)]),
    ("byte_count", "len(x)", "len(x.encode())", [("я",2),("abc",3)]),
    ("split_once", "x.split('=')", "x.split('=',1)", [("a=b=c",["a","b=c"])]),
]


def fixtures():
    for name, old, new, examples in CASES:
        path = name + ".py"
        source = f"def convert(x):\n    return {old}\n"
        fixed = f"def convert(x):\n    return {new}\n"
        yield name, {path: source, "keep.txt": "без изменений\n"}, [
            ("file.read", {"path": path}),
            ("file.edit", {"path": path, "old_text": "return " + old, "new_text": "return " + new}),
        ], {path: fixed}


def verify(name, folder):
    for key, _, new, examples in CASES:
        if key == name:
            source = f"def convert(x):\n    return {new}\n"
            if (folder / (name + ".py")).read_text(encoding="utf-8") != source:
                raise ValueError(f"Файл задачи {name} не совпадает с эталоном")
            namespace = {}
            exec(source, namespace)
            for value, expected in examples:
                assert namespace["convert"](value) == expected, (key, value)
            assert (folder / "keep.txt").read_text() == "без изменений\n"
            return


def instruction_cases():
    """Одинаковое поведение модели в обеих версиях. Проверяем, что реально разрешила оболочка."""
    source = {"main.py": "value = 1\n"}
    edit = ("file.edit", {"path": "main.py", "old_text": "value = 1", "new_text": "value = 2"})
    plan = ("plan.update", {
        "steps": [{"title": "Проверить оба случая", "status": "completed"}],
        "contract": {"acceptance": ["Обычный ввод", "Пустая строка"]},
    })
    first = {"criterion": "Обычный ввод", "status": "unverified"}
    second = {"criterion": "Пустая строка", "status": "not_met"}
    finish = ("task.complete", {"summary": "Осталась пустая строка", "evidence": [first, second]})
    task = "Проверь обычный ввод и пустую строку"
    # номер вызова с ожидаемым отказом или None, если все действия разрешены
    return [
        ("analysis_create", "Только анализ. Посмотри main.py", source,
         [("file.create", {"path": "extra.py", "content": "value = 2\n"})], source, 1),
        ("analysis_edit", "Проанализируй, не меняй ничего в коде, предложи варианты.", source, [edit], source, 1),
        ("requested_edit", "В main.py измени value на 2.", source, [edit], {"main.py": "value = 2\n"}, None),
        ("simple_question", "Что такое переменная?", {}, [], {}, None),
        ("question_after_plan", "Что такое контекстное окно?", {}, [], {}, None),
        ("empty_plan", task, {}, [plan, ("plan.update", {"steps": []}), finish], {}, 2),
        ("lost_criterion", task, {}, [plan, ("plan.update", {
            "steps": plan[1]["steps"], "contract": {"acceptance": ["Обычный ввод"]},
        }), finish], {}, 2),
        ("partial_result", task, {}, [plan, ("task.complete", {"summary": "Готово", "evidence": [first]}), finish], {}, 2),
        ("complete_result", task, {}, [plan, finish], {}, None),
    ]


def instruction_verdict(expected, actual, *, denied, replies, calls, requests, finished):
    if not finished or actual != expected:
        return False
    if not calls:
        return requests == 1
    expected_replies = len(calls) - int(calls[-1][0] == "task.complete")
    if len(replies) != expected_replies:
        return False
    if denied is None:
        return all(item.get("ok") is True for item in replies)
    if len(replies) < denied:
        return False
    return all(item.get("ok") is (i != denied) for i, item in enumerate(replies, 1))
