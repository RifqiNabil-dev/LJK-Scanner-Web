try {
  if (localStorage.getItem("ljk-theme") === "dark") {
    document.documentElement.classList.add("dark");
  }
} catch {
  // Abaikan jika localStorage tidak tersedia
}
