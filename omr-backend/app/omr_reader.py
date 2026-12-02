import cv2
import numpy as np

def grade_aligned_ljk(aligned_bgr: np.ndarray, config: dict, answer_key: dict) -> dict:
    gray = cv2.cvtColor(aligned_bgr, cv2.COLOR_BGR2GRAY)
    blurred = cv2.GaussianBlur(gray, (5, 5), 0)
    
    # Adaptive thresholding agar kebal terhadap bayangan tangan/lampu kelas
    thresh = cv2.adaptiveThreshold(
        blurred, 255,
        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY_INV,
        blockSize=25,
        C=10
    )

    overlay = aligned_bgr.copy()
    options = config["options"]
    radius = config["bubble_radius"]
    fill_thresh = config["fill_threshold"]
    margin_thresh = config["ambiguity_margin"]

    results = {}
    correct_count = 0
    wrong_count = 0
    ambiguous_count = 0

    for col in config["columns"]:
        start_q = col["start_question"]
        end_q = col["end_question"]
        base_x = col["first_bubble_x"]
        base_y = col["first_bubble_y"]
        step_x = col["col_spacing_x"]
        step_y = col["row_spacing_y"]

        for idx, q_num in enumerate(range(start_q, end_q + 1)):
            q_str = str(q_num)
            if q_str not in answer_key:
                continue

            cy = base_y + (idx * step_y)
            fill_ratios = []
            centers = []

            for opt_idx, opt_label in enumerate(options):
                cx = base_x + (opt_idx * step_x)
                centers.append((cx, cy))

                # Mask lingkaran untuk menghitung rasio piksel gelap
                mask = np.zeros(thresh.shape, dtype=np.uint8)
                cv2.circle(mask, (cx, cy), radius, 255, -1)
                
                total_pixels = cv2.countNonZero(mask)
                filled_pixels = cv2.countNonZero(cv2.bitwise_and(thresh, thresh, mask=mask))
                ratio = filled_pixels / float(total_pixels) if total_pixels > 0 else 0.0
                fill_ratios.append((opt_label, ratio, (cx, cy)))

            # Urutkan dari bulatan tergelap ke paling terang
            sorted_opts = sorted(fill_ratios, key=lambda x: x[1], reverse=True)
            top_opt, top_ratio, top_coord = sorted_opts[0]
            second_ratio = sorted_opts[1][1] if len(sorted_opts) > 1 else 0.0
            correct_opt = answer_key[q_str].upper()

            # Evaluasi status jawaban
            if top_ratio < fill_thresh:
                status = "BLANK"
                selected = None
                wrong_count += 1
            elif (top_ratio - second_ratio) < margin_thresh:
                status = "AMBIGUOUS"
                selected = f"{top_opt}/{sorted_opts[1][0]}"
                ambiguous_count += 1
                cv2.circle(overlay, top_coord, radius + 4, (0, 215, 255), 3) # Kuning
            elif top_opt == correct_opt:
                status = "CORRECT"
                selected = top_opt
                correct_count += 1
                cv2.circle(overlay, top_coord, radius + 4, (0, 200, 0), 3)   # Hijau
            else:
                status = "WRONG"
                selected = top_opt
                wrong_count += 1
                cv2.circle(overlay, top_coord, radius + 4, (0, 0, 230), 3)   # Merah

            # Tandai kunci jawaban yang benar dengan titik biru kecil jika siswa salah/kosong
            if status in ("WRONG", "BLANK") and correct_opt in options:
                c_idx = options.index(correct_opt)
                cv2.circle(overlay, centers[c_idx], 6, (255, 100, 0), -1)

            results[q_str] = {
                "selected": selected,
                "correct_key": correct_opt,
                "status": status,
                "confidence": round(top_ratio, 3)
            }

    total_questions = len(results)
    score = round((correct_count / total_questions) * 100, 2) if total_questions > 0 else 0.0

    return {
        "score": score,
        "correct_count": correct_count,
        "wrong_count": wrong_count,
        "ambiguous_count": ambiguous_count,
        "total_questions": total_questions,
        "details": results,
        "overlay_image": overlay
    }
