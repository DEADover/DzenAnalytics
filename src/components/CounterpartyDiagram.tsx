import { Coffee, Link2, Link2Off, Store } from "lucide-react";

function Purchase({ linked }: { linked: boolean }) {
  const id = linked ? "purchase-linked" : "purchase-unlinked";
  const Connection = linked ? Link2 : Link2Off;
  return (
    <svg role="img" aria-labelledby={`${id}-title ${id}-desc`} viewBox="0 0 280 412"
      className="block min-w-0 flex-[1_1_264px] max-w-[364px] fill-current text-text">
      <title id={`${id}-title`}>{linked ? "После привязки" : "До привязки"}</title>
      <desc id={`${id}-desc`}>
        В API Дзен-мани originalPayee — CAFE 01, payee — Кофейня. {linked
          ? "По merchant m-42 панель находит «Кофейню» в справочнике. У неё одна операция. Столбец «Контрагент» показывает название из внутреннего поля brand."
          : "Поля merchant и brand пусты. У «Кофейни» в справочнике ноль операций. Столбец «Контрагент» показывает имя из payee."}
      </desc>
      <text x="140" y="21" textAnchor="middle" fontSize="15" fontWeight="600">
        {linked ? "После привязки" : "До привязки"}
      </text>

      {/* Только merchant связывает операцию с записью справочника. */}
      <g className={linked ? "text-accent" : "text-muted"}>
        <path d="M36 164V182 M36 210V228" fill="none" stroke="currentColor"
          strokeWidth="2" strokeDasharray={linked ? undefined : "4 4"} />
        {linked && <path d="m31 221 5 6 5-6" fill="none" stroke="currentColor" strokeWidth="2" />}
        <Connection x={25} y={185} size={22} />
      </g>
      <text x="56" y="201" fontSize="13" fontWeight="500">
        {linked ? "Связь по ID m-42" : "Нет связи со справочником"}
      </text>

      <path d={`M8 164V44a8 8 0 0 1 8-8h248a8 8 0 0 1 8 8v120h-4${"l-8-4-8 4".repeat(16)}Z`}
        className="fill-panel stroke-border" />
      <Coffee x={20} y={45} size={20} strokeWidth={1.6} className="text-muted" />
      <text x="48" y="60" fontSize="13" fontWeight="600">API Дзен-мани</text>
      <text x="256" y="60" textAnchor="end" fontSize="14" fontWeight="500">−250 ₽</text>
      <path d="M20 74H260" className="stroke-border" />
      <g fontSize="13" className="font-mono fill-muted">
        <text x="24" y="96">originalPayee</text>
        <text x="24" y="121">payee</text>
        <text x="24" y="146">merchant</text>
      </g>
      <g textAnchor="end" fontSize="14">
        <text x="256" y="96">CAFE 01</text>
        <text x="256" y="121">Кофейня</text>
        <text x="256" y="146" className={linked ? "font-semibold" : "fill-muted"}>{linked ? "m-42" : "пусто"}</text>
      </g>

      <rect x="8" y="228" width="264" height="60" rx="8"
        className={linked ? "fill-accent/10 stroke-accent/60" : "fill-panel stroke-border"} />
      <Store x={24} y={246} size={24} strokeWidth={1.6} className={linked ? "text-accent" : "text-muted"} />
      <text x="60" y="251" fontSize="12" className="fill-muted">Справочник · ID m-42</text>
      <text x="60" y="273" fontSize="15" fontWeight="600">Кофейня</text>
      <text x="256" y="273" textAnchor="end" fontSize="14" fontWeight="600">
        {linked ? "1 операция" : "0 операций"}
      </text>

      <rect x="8" y="300" width="264" height="104" rx="8" className="fill-panel stroke-border" />
      <text x="24" y="322" fontSize="13" fontWeight="600">DzenAnalytics</text>
      <text x="24" y="345" fontSize="13" className="font-mono fill-muted">brand</text>
      <text x="256" y="345" fontSize="14" textAnchor="end" className={linked ? "font-semibold" : "fill-muted"}>
        {linked ? "Кофейня" : "пусто"}
      </text>
      <path d="M20 356H260" className="stroke-border" />
      <text x="24" y="374" fontSize="12" className="fill-muted">Столбец «Контрагент»</text>
      <text x="24" y="393" fontSize="15" fontWeight="600">Кофейня</text>
      <text x="256" y="393" textAnchor="end" fontSize="13">из <tspan className="font-mono font-semibold">{linked ? "brand" : "payee"}</tspan></text>
    </svg>
  );
}

export function CounterpartyDiagram() {
  return (
    <figure aria-label="Одна покупка до и после привязки"
      className="my-4 flex flex-wrap justify-center gap-4 rounded-lg bg-panel2/60 p-2 max-sm:-mx-2 sm:p-4">
      <Purchase linked={false} />
      <Purchase linked />
    </figure>
  );
}
