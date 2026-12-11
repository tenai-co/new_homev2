# 회사소개서 PDF 마무리: 끝의 빈 쪽 제거 + 큰 사진을 화면 해상도 JPEG로 바꿔 용량 줄이기
# 사용법: py -3 finish_pdf.py 입력.pdf 출력.pdf   (PyMuPDF 필요: pip install pymupdf)
import sys
import fitz

src, dst = sys.argv[1], sys.argv[2]
d = fitz.open(src)
if len(d) and not d[-1].get_text().strip():
    d.delete_page(len(d) - 1)

done = 0
for x in range(1, d.xref_length()):
    try:
        if d.xref_get_key(x, 'Subtype')[1] != '/Image':
            continue
        raw = d.xref_stream_raw(x)
        if len(raw) < 120_000 or d.xref_get_key(x, 'ImageMask')[1] == 'true':
            continue
        pix = fitz.Pixmap(d, x)
        if pix.alpha:
            pix = fitz.Pixmap(pix, 0)
        if pix.colorspace and pix.colorspace.n != 3:
            pix = fitz.Pixmap(fitz.csRGB, pix)
        if pix.width > 1920:
            pix = fitz.Pixmap(pix, 1920, max(1, int(pix.height * 1920 / pix.width)))
        jpg = pix.tobytes('jpeg', jpg_quality=80)
        if len(jpg) >= len(raw):
            continue
        d.update_stream(x, jpg, compress=False)
        for k, v in [('Filter', '/DCTDecode'), ('DecodeParms', 'null'), ('Width', str(pix.width)),
                     ('Height', str(pix.height)), ('ColorSpace', '/DeviceRGB'), ('BitsPerComponent', '8')]:
            d.xref_set_key(x, k, v)
        done += 1
    except Exception as e:  # 바꾸지 못한 그림은 원래대로 둔다
        print('skip', x, e)

d.save(dst, garbage=4, deflate=True, clean=True)
print('pages', len(fitz.open(dst)), 'images converted', done)
