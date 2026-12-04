import FileManager from "../components/FileManager.jsx";

export default function FilesPage() {
  return (
    <main className="page">
      <header className="page-header">
        <div>
          <h1>فایل‌ها</h1>
          <p className="muted">
            ضبط‌های همگام‌شده از گوشی. پخش و دانلود از اینجا فایل را رمزگشایی می‌کند.
          </p>
        </div>
      </header>
      <FileManager />
    </main>
  );
}
