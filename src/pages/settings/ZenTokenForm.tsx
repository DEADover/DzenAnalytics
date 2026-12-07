import { useState } from "react";
import { ChevronRight, ExternalLink, Eye, EyeOff, Loader2, Unlink } from "lucide-react";

export function CurrentZenToken({ token, busy, onDisconnect }: {
  token: string;
  busy: boolean;
  onDisconnect: () => void;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="w-[20.5rem] max-w-full">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
        <label htmlFor="zen-current-token">Текущий токен Дзен-мани</label>
        <button type="button" onClick={onDisconnect} disabled={busy}
          className="inline-flex items-center gap-1 rounded-sm py-1 hover:text-expense disabled:opacity-50">
          <Unlink className="h-3 w-3" /> Отключить
        </button>
      </div>
      <div className="relative">
        <input id="zen-current-token" readOnly type={visible ? "text" : "password"} value={token}
          autoComplete="off" spellCheck={false} className="input h-[34px] w-full pr-9 font-mono text-sm" />
        <button type="button" onClick={() => setVisible(!visible)}
          aria-label={visible ? "Скрыть токен" : "Показать токен"}
          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-muted hover:text-text">
          {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      </div>
    </div>
  );
}

interface ZenTokenFormProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => Promise<void>;
  busy: boolean;
  replacement?: boolean;
  alternate?: boolean;
}

export function ZenTokenForm({ value, onChange, onSubmit, busy, replacement, alternate }: ZenTokenFormProps) {
  const [visible, setVisible] = useState(false);
  const label = replacement ? "Новый токен Дзен-мани" : "Токен Дзен-мани";
  const form = (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (value.trim() && !busy) void onSubmit();
      }}
    >
      <div className="flex items-center justify-between max-w-md gap-3">
        <label htmlFor="zen-connection-token" className="text-sm font-medium">{replacement ? "Новый токен" : "Личный токен"}</label>
        <a href="https://zerro.app/token" target="_blank" rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
          Получить токен <ExternalLink className="w-3 h-3" aria-hidden="true" />
        </a>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-40 max-w-md flex-1">
          <input id="zen-connection-token" type={visible ? "text" : "password"}
            aria-label={label} placeholder={replacement ? "Вставьте новый токен" : "Вставьте токен"}
            value={value} onChange={(event) => onChange(event.target.value)} disabled={busy}
            autoComplete="off" spellCheck={false} className="input w-full pr-9 text-sm font-mono" />
          <button type="button" onClick={() => setVisible(!visible)}
            aria-label={visible ? "Скрыть токен" : "Показать токен"}
            className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-muted hover:text-text">
            {visible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
        </div>
        <button type="submit" disabled={!value.trim() || busy}
          className={alternate ? "btn-ghost text-sm" : "btn-primary text-sm"}>
          {busy && <Loader2 className="w-4 h-4 animate-spin" />}
          {busy ? "Подключаем…" : replacement ? "Заменить токен" : "Подключить"}
        </button>
      </div>
    </form>
  );
  if (!alternate || replacement) return form;
  return (
    <details className="settings-disclosure group">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded text-sm text-muted hover:text-text [&::-webkit-details-marker]:hidden">
        <ChevronRight className="w-4 h-4 transition-transform motion-reduce:transition-none group-open:rotate-90" aria-hidden="true" /> Войти по токену
      </summary>
      <div className="min-h-0 overflow-clip">
        <div className="p-1 pt-3">{form}</div>
      </div>
    </details>
  );
}
