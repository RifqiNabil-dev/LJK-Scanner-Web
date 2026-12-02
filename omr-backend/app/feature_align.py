import cv2
import numpy as np

def align_to_template(
    photo_bgr: np.ndarray,
    template_bgr: np.ndarray,
    target_width: int,
    target_height: int,
    min_matches: int = 15
) -> np.ndarray:
    # Samakan ukuran template ke dimensi konfigurasi standar
    template_resized = cv2.resize(template_bgr, (target_width, target_height))
    
    gray_photo = cv2.cvtColor(photo_bgr, cv2.COLOR_BGR2GRAY)
    gray_template = cv2.cvtColor(template_resized, cv2.COLOR_BGR2GRAY)

    # Deteksi titik fitur unik (kop, tabel, huruf opsi)
    detector = cv2.AKAZE_create()
    kp1, des1 = detector.detectAndCompute(gray_photo, None)
    kp2, des2 = detector.detectAndCompute(gray_template, None)

    if des1 is None or des2 is None:
        raise ValueError("Fitur visual pada foto tidak terdeteksi. Pastikan gambar jelas dan tidak buram.")

    matcher = cv2.BFMatcher(cv2.NORM_HAMMING)
    raw_matches = matcher.knnMatch(des1, des2, k=2)

    # Lowe's ratio test untuk menyaring kecocokan palsu
    good_matches = []
    for m, n in raw_matches:
        if m.distance < 0.75 * n.distance:
            good_matches.append(m)

    if len(good_matches) < min_matches:
        raise ValueError(f"Pencocokan kertas gagal ({len(good_matches)} titik cocok). Posisikan seluruh LJK di dalam bingkai.")

    src_pts = np.float32([kp1[m.queryIdx].pt for m in good_matches]).reshape(-1, 1, 2)
    dst_pts = np.float32([kp2[m.trainIdx].pt for m in good_matches]).reshape(-1, 1, 2)

    # Hitung matriks transformasi perspektif (Homography)
    H, _ = cv2.findHomography(src_pts, dst_pts, cv2.RANSAC, 5.0)
    if H is None:
        raise ValueError("Gagal menghitung sudut kemiringan kertas.")

    aligned_bgr = cv2.warpPerspective(photo_bgr, H, (target_width, target_height))
    return aligned_bgr
