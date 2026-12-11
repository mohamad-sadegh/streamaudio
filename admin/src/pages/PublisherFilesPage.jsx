import { Link, useParams } from "react-router-dom";
import { useCallback, useEffect, useState } from "react";
import { Publishers } from "../api.js";
import FileManager from "../components/FileManager.jsx";

export default function PublisherFilesPage() {
  const { id } = useParams();
  const [publisher, setPublisher] = useState(null);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    const data = await Publishers.get(id);
    setPublisher(data.publisher);
  }, [id]);

  useEffect(() => {
    refresh().catch((err) => setError(err.message));
  }, [refresh]);

  if (!publisher && !error) {
    return (
      <main className="page">
        <div className="manage-loading">
          <div className="boot-pulse" />
          <p className="muted">در حال بارگذاری فایل‌ها…</p>
        </div>
      </main>
    );
  }

  if (!publisher) {
    return (
      <main className="page">
        <div className="manage-empty">
          <p className="error">{error || "ناشر پیدا نشد"}</p>
          <Link className="btn-link" to="/publishers">
            بازگشت به ناشران
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="page">
      <header className="page-header">
        <div>
          <p className="manage-back">
            <Link to="/publishers">← ناشران</Link>
            {" · "}
            <Link to={`/publishers/${id}`}>مدیریت</Link>
          </p>
          <h1>فایل‌ها — {publisher.label || publisher.username}</h1>
          <p className="mono muted small manage-path">{publisher.streamPath}</p>
        </div>
      </header>

      {error ? <p className="error">{error}</p> : null}

      <FileManager publisherId={id} />
    </main>
  );
}
