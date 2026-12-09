import FileManager from "../components/FileManager.jsx";

export default function FilesPage() {
  return (
    <main className="page">
      <header className="page-header">
        <div>
          <h1>فایل‌ها</h1>
          <p className="muted">
            ضبط‌های روی سرور و موجود روی گوشی آنلاین. دانلود از گوشی ابتدا همگام می‌کند؛
            پخش فایل‌های روی سرور را رمزگشایی می‌کند.
          </p>
        </div>
      </header>
      <FileManager />
    </main>
  );
}
