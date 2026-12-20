#!/usr/bin/env python3
"""用 python-docx 原生排版课程大作业技术报告，不依赖 Pandoc 转换。

正文内容来自 docs/时空地理计算智能体构建_课程大作业技术报告.md，但 Word 的封面、摘要页、
文档结构页、页眉页脚、标题/表格/图注样式均由本脚本重新生成。
"""

from __future__ import annotations

import re
import argparse
from pathlib import Path

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Inches, Pt, RGBColor

ROOT = Path(__file__).resolve().parents[1]
MD = ROOT / "docs" / "时空地理计算智能体构建_课程大作业技术报告.md"
OUT = ROOT / "docs" / "时空地理计算智能体构建_课程大作业技术报告.docx"


def set_east_asia(element, font_name: str) -> None:
    rpr = element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.append(rfonts)
    rfonts.set(qn("w:eastAsia"), font_name)


def set_style_east_asia(style, font_name: str) -> None:
    rpr = style.element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.append(rfonts)
    rfonts.set(qn("w:eastAsia"), font_name)


def add_inline(paragraph, text: str, size: float | None = None, color=None):
    """解析 **粗体** 和 `行内代码`，其余文本原样写入。"""
    for part in re.split(r"(\*\*.*?\*\*|`[^`]*`)", text):
        if not part:
            continue
        if part.startswith("**") and part.endswith("**") and len(part) >= 4:
            run = paragraph.add_run(part[2:-2])
            run.bold = True
        elif part.startswith("`") and part.endswith("`") and len(part) >= 2:
            run = paragraph.add_run(part[1:-1])
            run.font.name = "Consolas"
            set_east_asia(run._element, "Consolas")
            run.font.size = Pt(8.8)
        else:
            run = paragraph.add_run(part)
        if size is not None and not part.startswith("`"):
            run.font.size = Pt(size)
        if color is not None:
            run.font.color.rgb = color
    return paragraph


def add_bottom_border(paragraph, color: str = "1F4E79", size: int = 8) -> None:
    ppr = paragraph._p.get_or_add_pPr()
    pbdr = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), str(size))
    bottom.set(qn("w:space"), "4")
    bottom.set(qn("w:color"), color)
    pbdr.append(bottom)
    ppr.append(pbdr)


def set_cell_shading(cell, color: str) -> None:
    tcpr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:fill"), color)
    tcpr.append(shd)


def set_repeat_header(row) -> None:
    trpr = row._tr.get_or_add_trPr()
    marker = OxmlElement("w:tblHeader")
    marker.set(qn("w:val"), "true")
    trpr.append(marker)


def set_paragraph_shading(paragraph, color: str = "F3F4F6") -> None:
    ppr = paragraph._p.get_or_add_pPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:fill"), color)
    ppr.append(shd)


def add_page_field(paragraph) -> None:
    paragraph.add_run("第 ")
    field = OxmlElement("w:fldSimple")
    field.set(qn("w:instr"), "PAGE")
    run = OxmlElement("w:r")
    text = OxmlElement("w:t")
    text.text = "1"
    run.append(text)
    field.append(run)
    paragraph._p.append(field)
    paragraph.add_run(" 页")


def configure_styles(doc: Document) -> None:
    styles = doc.styles

    normal = styles["Normal"]
    normal.font.name = "Times New Roman"
    normal.font.size = Pt(10.5)
    normal.paragraph_format.line_spacing = 1.25
    normal.paragraph_format.space_after = Pt(6)
    set_style_east_asia(normal, "宋体")

    heading_specs = [
        ("Heading 1", 17, "1F4E79", 12, 8),
        ("Heading 2", 13.5, "2E74B5", 10, 6),
        ("Heading 3", 11.5, "333333", 8, 4),
    ]
    for name, size, color, before, after in heading_specs:
        style = styles[name]
        style.font.name = "微软雅黑"
        style.font.size = Pt(size)
        style.font.bold = True
        style.font.color.rgb = RGBColor.from_string(color)
        style.paragraph_format.space_before = Pt(before)
        style.paragraph_format.space_after = Pt(after)
        style.paragraph_format.keep_with_next = True
        set_style_east_asia(style, "微软雅黑")

    caption_name = "Figure Caption"
    if caption_name not in styles:
        caption = styles.add_style(caption_name, WD_STYLE_TYPE.PARAGRAPH)
        caption.base_style = styles["Normal"]
        caption.font.size = Pt(9)
        caption.font.italic = True
        caption.font.color.rgb = RGBColor(0x59, 0x59, 0x59)
        caption.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.CENTER
        caption.paragraph_format.space_before = Pt(3)
        caption.paragraph_format.space_after = Pt(10)

    code_name = "Code Block"
    if code_name not in styles:
        code = styles.add_style(code_name, WD_STYLE_TYPE.PARAGRAPH)
        code.base_style = styles["Normal"]
        code.font.name = "Consolas"
        code.font.size = Pt(8.5)
        code.paragraph_format.left_indent = Cm(0.4)
        code.paragraph_format.right_indent = Cm(0.2)
        code.paragraph_format.space_before = Pt(2)
        code.paragraph_format.space_after = Pt(8)
        code.paragraph_format.line_spacing = 1.0
        code.paragraph_format.keep_together = True
        set_style_east_asia(code, "宋体")


def add_cover(doc: Document, meta: dict[str, str]) -> None:
    for _ in range(5):
        doc.add_paragraph()

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run("时空地理计算智能体构建")
    run.bold = True
    run.font.name = "微软雅黑"
    run.font.size = Pt(30)
    run.font.color.rgb = RGBColor(0x1F, 0x4E, 0x79)
    set_east_asia(run._element, "微软雅黑")

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run("课程大作业技术报告")
    run.font.name = "微软雅黑"
    run.font.size = Pt(18)
    run.font.color.rgb = RGBColor(0x40, 0x40, 0x40)
    set_east_asia(run._element, "微软雅黑")

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run("多媒体技术课程大作业")
    run.font.size = Pt(12)
    run.font.color.rgb = RGBColor(0x70, 0x70, 0x70)
    add_bottom_border(p)

    for _ in range(2):
        doc.add_paragraph()

    for key in ("课程", "小组", "成员", "日期"):
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        label = p.add_run(f"{key}：")
        label.bold = True
        label.font.size = Pt(12)
        p.add_run(meta.get(key, ""))
        for run in p.runs[1:]:
            run.font.size = Pt(12)

    for _ in range(4):
        doc.add_paragraph()
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run("第七组 · 2026 年 12 月")
    run.font.size = Pt(10)
    run.font.color.rgb = RGBColor(0x80, 0x80, 0x80)


def add_abstract(doc: Document, abstract_lines: list[str]) -> None:
    p = doc.add_paragraph(style="Heading 1")
    p.paragraph_format.page_break_before = False
    p.add_run("摘要")

    for line in abstract_lines:
        if line.strip():
            add_inline(doc.add_paragraph(), line.strip())

    p = doc.add_paragraph()
    label = p.add_run("关键词：")
    label.bold = True
    p.add_run("时空地理计算；大语言模型；工具调用；检索增强；评测体系")


def add_structure(doc: Document) -> None:
    p = doc.add_paragraph(style="Heading 1")
    p.paragraph_format.page_break_before = True
    p.add_run("文档结构")

    rows = [
        ("1 题目理解与目标", "问题背景、目标边界、核心挑战、指标口径"),
        ("2 总体架构", "A/B/C 分层、端到端数据流、接口契约、架构演进"),
        ("3 算子与自主实现标注", "16 个算子、算法边界、错误契约、自主实现标注"),
        ("4 知识库与检索", "22 条知识、分词与 BM25、检索对比、地名解析"),
        ("5 智能体编排、纠错与并行", "工具循环、三种模式、纠错、安全、会话、经验路径、数值一致性"),
        ("6 评测体系与结果", "固定测试集、C 端评测流程、主评测结果、自动测试"),
        ("7 横向对比", "检索对比、四种配置、工具模式、经验路径"),
        ("8 失败分析", "阶段性失败、主评测告警、开发过程中的问题与修正"),
        ("9 局限与改进计划", "已完成、已改进、计划中与未完成"),
        ("10 分工与阶段进展", "成员分工、汇报节点、关键决策"),
        ("11 总结", "项目结论与主要价值"),
        ("附录 A–D", "复现命令、文件清单、术语、关键界面截图"),
    ]
    table = doc.add_table(rows=1, cols=2)
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    header = table.rows[0]
    set_repeat_header(header)
    for cell, text in zip(header.cells, ("章节", "主要内容")):
        set_cell_shading(cell, "1F4E79")
        p = cell.paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = p.add_run(text)
        run.bold = True
        run.font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
        run.font.size = Pt(9)
    for title, desc in rows:
        cells = table.add_row().cells
        cells[0].text = title
        cells[1].text = desc
        for cell in cells:
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            for p in cell.paragraphs:
                for run in p.runs:
                    run.font.size = Pt(9)


def add_table(doc: Document, rows: list[list[str]]) -> None:
    if not rows:
        return
    cols = max(len(r) for r in rows)
    table = doc.add_table(rows=len(rows), cols=cols)
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    set_repeat_header(table.rows[0])
    for r_idx, row in enumerate(rows):
        for c_idx in range(cols):
            text = row[c_idx] if c_idx < len(row) else ""
            cell = table.cell(r_idx, c_idx)
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            p = cell.paragraphs[0]
            p.paragraph_format.space_after = Pt(0)
            if r_idx == 0:
                set_cell_shading(cell, "1F4E79")
                run = p.add_run(text.replace("**", ""))
                run.bold = True
                run.font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
                run.font.size = Pt(8.8)
            else:
                add_inline(p, text, size=8.8)


def add_code_block(doc: Document, code_lines: list[str]) -> None:
    p = doc.add_paragraph(style="Code Block")
    for i, line in enumerate(code_lines):
        run = p.add_run(line)
        run.font.name = "Consolas"
        run.font.size = Pt(8.5)
        set_east_asia(run._element, "宋体")
        if i < len(code_lines) - 1:
            run.add_break()
    set_paragraph_shading(p)


def is_special(line: str) -> bool:
    s = line.strip()
    return (
        not s
        or s == "---"
        or s.startswith("```")
        or s.startswith("|")
        or s.startswith("![")
        or s.startswith(">")
        or s.startswith("- ")
        or re.match(r"^\d+\.\s", s) is not None
        or s.startswith("#")
    )


def add_body(doc: Document, lines: list[str]) -> int:
    i = 0
    fig_idx = 0
    while i < len(lines):
        line = lines[i]
        s = line.strip()
        if not s or s == "---":
            i += 1
            continue

        if s.startswith("```"):
            code: list[str] = []
            i += 1
            while i < len(lines) and not lines[i].strip().startswith("```"):
                code.append(lines[i])
                i += 1
            i += 1
            add_code_block(doc, code)
            continue

        if s.startswith("|"):
            table_lines: list[str] = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                table_lines.append(lines[i].strip())
                i += 1
            rows: list[list[str]] = []
            for row_line in table_lines:
                cells = [c.strip() for c in row_line.strip("|").split("|")]
                if all(re.fullmatch(r":?-{2,}:?", c.replace(" ", "")) for c in cells):
                    continue
                rows.append(cells)
            add_table(doc, rows)
            continue

        m_img = re.match(r"^!\[(.*?)\]\((.*?)\)", s)
        if m_img:
            alt, rel = m_img.groups()
            image_path = (MD.parent / rel).resolve()
            p = doc.add_paragraph()
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            p.add_run().add_picture(str(image_path), width=Inches(6.15))
            fig_idx += 1
            caption = doc.add_paragraph(style="Figure Caption")
            caption.add_run(f"图 D-{fig_idx}  {alt}")
            i += 1
            continue

        m_heading = re.match(r"^(#{2,4})\s+(.*)$", s)
        if m_heading:
            level = len(m_heading.group(1)) - 1
            style = f"Heading {level}"
            p = doc.add_paragraph(style=style)
            if level == 1:
                p.paragraph_format.page_break_before = True
            add_inline(p, m_heading.group(2))
            i += 1
            continue

        if s.startswith("- "):
            while i < len(lines) and lines[i].strip().startswith("- "):
                p = doc.add_paragraph(style="List Bullet")
                add_inline(p, lines[i].strip()[2:].strip())
                i += 1
            continue

        if re.match(r"^\d+\.\s", s):
            while i < len(lines) and re.match(r"^\d+\.\s", lines[i].strip()):
                p = doc.add_paragraph()
                p.paragraph_format.left_indent = Cm(0.75)
                p.paragraph_format.first_line_indent = Cm(-0.45)
                add_inline(p, lines[i].strip())
                i += 1
            continue

        if s.startswith(">"):
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Cm(0.6)
            p.paragraph_format.space_after = Pt(8)
            run = p.add_run(s[1:].strip())
            run.font.italic = True
            run.font.color.rgb = RGBColor(0x59, 0x59, 0x59)
            i += 1
            continue

        para_lines = [s]
        i += 1
        while i < len(lines) and not is_special(lines[i]):
            para_lines.append(lines[i].strip())
            i += 1
        add_inline(doc.add_paragraph(), " ".join(para_lines))
    return fig_idx


def build(md_path: Path | None = None, out_path: Path | None = None) -> None:
    global MD, OUT
    if md_path is not None:
        MD = md_path
    if out_path is not None:
        OUT = out_path
    lines = MD.read_text(encoding="utf-8").splitlines()
    meta: dict[str, str] = {}
    for line in lines[:12]:
        if line.startswith("- ") and "：" in line:
            key, value = line[2:].split("：", 1)
            meta[key.strip()] = value.strip()

    abstract_lines: list[str] = []
    in_abstract = False
    for line in lines:
        if line.strip() == "## 摘要":
            in_abstract = True
            continue
        if in_abstract:
            if line.strip() == "---":
                break
            abstract_lines.append(line)

    body_start = next(
        idx for idx, line in enumerate(lines) if line.strip() == "## 1. 题目理解与目标"
    )

    doc = Document()
    for section in doc.sections:
        section.page_width = Cm(21)
        section.page_height = Cm(29.7)
        section.top_margin = Cm(2.2)
        section.bottom_margin = Cm(2.0)
        section.left_margin = Cm(2.2)
        section.right_margin = Cm(2.2)
        section.header_distance = Cm(1.2)
        section.footer_distance = Cm(1.0)

    doc.core_properties.title = "时空地理计算智能体构建 · 课程大作业技术报告"
    doc.core_properties.author = "第七组（张悦明、姚冬晨、赵佳辉）"
    doc.core_properties.subject = "多媒体技术课程大作业"
    configure_styles(doc)

    add_cover(doc, meta)

    section2 = doc.add_section(WD_SECTION.NEW_PAGE)
    section2.header.is_linked_to_previous = False
    section2.footer.is_linked_to_previous = False
    page_number_start = OxmlElement("w:pgNumType")
    page_number_start.set(qn("w:start"), "1")
    section2._sectPr.append(page_number_start)

    header_p = section2.header.paragraphs[0]
    header_p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    header_run = header_p.add_run("时空地理计算智能体构建 · 课程大作业技术报告")
    header_run.font.size = Pt(8.5)
    header_run.font.color.rgb = RGBColor(0x80, 0x80, 0x80)

    footer_p = section2.footer.paragraphs[0]
    footer_p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_page_field(footer_p)
    for run in footer_p.runs:
        run.font.size = Pt(8.5)
        run.font.color.rgb = RGBColor(0x80, 0x80, 0x80)

    add_abstract(doc, abstract_lines)
    add_structure(doc)
    add_body(doc, lines[body_start:])
    doc.save(OUT)
    print(f"生成 {OUT}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="生成课程大作业技术报告 Word 文档")
    parser.add_argument("--input", default=str(MD), help="Markdown 源文件")
    parser.add_argument("--output", default=str(OUT), help="输出 DOCX 文件")
    args = parser.parse_args()
    build(Path(args.input), Path(args.output))
