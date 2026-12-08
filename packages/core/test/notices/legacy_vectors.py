"""Extract v1 expected results from checked-in fixtures. This script makes no requests."""
import ast
import datetime as dt
import json
from pathlib import Path

from jlu_toolkit import article, college, oa, rooms

FIXTURES = Path("tests/fixtures")
NOW = dt.datetime(2026, 11, 3, 10)


def read(path):
    return (FIXTURES / path).read_text(encoding="utf-8", errors="replace")


def values(file, fn=None):
    tree = ast.parse(Path("tests", file).read_text(encoding="utf-8"))
    nodes = next(n.body for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == fn) if fn else tree.body
    return {n.targets[0].id: n.value for n in nodes if isinstance(n, ast.Assign) and isinstance(n.targets[0], ast.Name)}


lists = [("test_oa.py::LIST", ast.literal_eval(values("test_oa.py")["LIST"])),
         ("oa_live_p1.html", read("oa_live_p1.html"))]
oa_lists = [(name, html, oa.parse_list(html, NOW)) for name, html in lists]
details = [("test_oa.py::DETAIL", ast.literal_eval(values("test_oa.py")["DETAIL"])),
           ("test_article.py::malformed", ast.literal_eval(
               values("test_article.py", "test_oa_malformed_body_falls_back_to_loose_cut")["h"]))]
details.extend((p.name, p.read_text(encoding="utf-8", errors="replace")) for p in sorted((FIXTURES / "oa").glob("*.html")))
oa_details = [(name, html, oa.parse_detail(html)) for name, html in details]

college_lists = [(ch, read("college/" + ch.replace("-", "_") + ".html")) for ch in ("csw-xytz", "ccst-xytz")]
for function, cases in (
    ("test_parse_hospital_pages", [("divli", "zrlyyy-tzgg"), ("content", "jdey-xwdt"), ("eyou", "jdyy-kx")]),
    ("test_structured_titles_drop_index_date_and_summary", [("dce", "dce-tzgg"), ("phy", "phy-tzgg"), ("spxy", "spxy-tztg"),
                                                          ("jdey", "jdey-gsgg"), ("xw", "jdey-xwdt")]),
    ("test_offsite_links_dropped", [("html", "csw-xytz")]),
):
    local = values("test_college.py", function)
    college_lists.extend((ch, ast.literal_eval(local[key])) for key, ch in cases)

college_details = []
for file, ch, url in (
    ("csw_detail.html", "csw-xytz", "https://csw.jlu.edu.cn/info/1009/8158.htm"),
    ("jdyy_detail.html", "jdyy-kx", "https://www.jdyy.cn/index.php?m=home&c=View&a=index&aid=87413"),
    ("jdey_detail.html", "jdey-xwdt", "https://www.jdey.com.cn/xwzx3/xwdt2/content_105728.html"),
    ("zrlyyy_detail.html", "zrlyyy-xxgg", "https://www.zrlyyy.com/wujia_detail_g7yU_59/233772.html"),
):
    html = read("college/" + file)
    college_details.append((file, url, html, college.fetch_detail({"channel": ch, "url": url}, getter=lambda _: html)))
word = ast.literal_eval(values("test_article.py")["WORD"])
word_base = ast.literal_eval(values("test_article.py")["BASE"])
college_details.append(("test_article.py::WORD", word_base, word, article.extract(word, word_base)))

deep_details = []
base = "https://ccst.jlu.edu.cn/info/1/2.htm"
for name, markup in (
    ("p", "<p>菜单" * 200),
    ("li", "<ul>" + "<li>菜单" * 170 + "</ul>"),
    ("option", "<select>" + "<option>选项" * 150 + "</select>"),
    ("td", "<table><tr>" + "<td>格" * 120 + "</table>"),
):
    html = "<div>" * 100 + markup + "</div>" * 100 + '<div class="v_news_content"><p>正文内容</p></div>'
    deep_details.append((name, base, html, article.extract(html, base)["text"]))
html = ('<div class="v_news_content">' + "<span>" * 100 + "<p>正文" * 5 + "<td>格" * 120
        + "</span>" * 100 + '</div><div class="footer">版权所有 联系我们</div>')
deep_details.append(("页脚", base, html, article.extract(html, base)["text"]))

room_meta = ast.literal_eval(values("test_rooms.py")["META"])
q = rooms.RoomQuery("01", "2026-10-15", 1, 2, term="2026-2027-1", week=6, weekday=4)
legacy_form = rooms._paged(rooms._with_filters(rooms._meta_scheme(rooms.parse_meta(room_meta)["fields"]), [])(q))
room_rows = json.loads(read("replay/rooms_rows.json"))
catalog = college.all_source_channels()
catalog.pop(oa.DEFAULT_CHANNEL)
print(json.dumps({
    "oa_lists": oa_lists, "oa_details": oa_details,
    "college_lists": [(ch, html, college.parse_list(html, ch)) for ch, html in college_lists],
    "college_details": college_details, "deep_details": deep_details, "catalog": catalog,
    "room": [room_meta, rooms.parse_meta(room_meta), legacy_form, room_rows, [rooms.row_to_room(r).to_dict() for r in room_rows]],
}, ensure_ascii=True))
