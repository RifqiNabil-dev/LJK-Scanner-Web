import cv2
import json

IMAGE_PATH = "master_template.jpg"
TARGET_W, TARGET_H = 1240, 1754

img = cv2.imread(IMAGE_PATH)
img = cv2.resize(img, (TARGET_W, TARGET_H))
display = img.copy()

points = []
prompts = [
    "1. Klik tengah bulatan SOAL 1 OPSI A",
    "2. Klik tengah bulatan SOAL 1 OPSI TERAKHIR (misal E)",
    "3. Klik tengah bulatan SOAL TERAKHIR DI KOLOM INI OPSI A"
]

def on_click(event, x, y, flags, param):
    if event == cv2.EVENT_LBUTTONDOWN and len(points) < 3:
        points.append((x, y))
        cv2.circle(display, (x, y), 6, (0, 0, 255), -1)
        cv2.imshow("Kalibrasi LJK", display)
        
        if len(points) < 3:
            print(prompts[len(points)])
        else:
            num_opts = int(input("Masukkan jumlah opsi (misal 4 untuk A-D, 5 untuk A-E): "))
            num_rows = int(input("Masukkan jumlah soal dalam kolom ini (misal 20): "))
            
            col_spacing_x = round((points[1][0] - points[0][0]) / (num_opts - 1))
            row_spacing_y = round((points[2][1] - points[0][1]) / (num_rows - 1))
            
            result = {
                "first_bubble_x": points[0][0],
                "first_bubble_y": points[0][1],
                "col_spacing_x": col_spacing_x,
                "row_spacing_y": row_spacing_y
            }
            print("\nSalin konfigurasi kolom ini ke ljk_config.json:")
            print(json.dumps(result, indent=2))

print(prompts[0])
cv2.imshow("Kalibrasi LJK", display)
cv2.setMouseCallback("Kalibrasi LJK", on_click)
cv2.waitKey(0)
cv2.destroyAllWindows()
