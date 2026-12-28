import { t as translate } from './translate.ts'
import type { Modifier } from '@dinehalo/pricing'
export function Modifiers({
  groups,
  change,
}: {
  groups: Modifier[]
  change: (groups: Modifier[]) => void
}) {
  return (
    <details>
      <summary data-field="modifiers">
        {translate('附加选项与数量 ·')} {groups.length} {translate('组')}
      </summary>
      {groups.map((g, i) => {
        function update(fields: Partial<Modifier>) {
          change(groups.map((v, j) => (i === j ? { ...v, ...fields } : v)))
        }
        return (
          <div className="review" key={i}>
            <div className="fields">
              <label>
                {translate('组名')}
                <input
                  data-field={'group-' + i}
                  value={g.name}
                  onChange={(e) => update({ name: e.target.value })}
                />
              </label>
              {(
                [
                  ['min', '最少份数'],
                  ['max', '最多份数'],
                  ['perItem', '同项上限'],
                  ['minKinds', '最少种类'],
                  ['maxKinds', '最多种类'],
                ] as const
              ).map(([k, l]) => (
                <label key={k}>
                  {translate(l)}
                  <input
                    type="number"
                    min={0}
                    max={10}
                    data-field={'group-' + i + '-' + k}
                    value={g[k]}
                    onChange={(e) => update({ [k]: +e.target.value })}
                  />
                </label>
              ))}
            </div>
            {g.options.map((o, j) => (
              <div key={j} className="flex gap-2 my-2">
                {(
                  [
                    ['zh', '中文'],
                    ['en', '英文'],
                    ['extra', '加价（分）'],
                  ] as const
                ).map(([key, title]) => (
                  <label key={key}>
                    {translate(title)}
                    <input
                      type={key === 'extra' ? 'number' : 'text'}
                      data-field={'group-' + i + '-' + j + '-' + key}
                      value={o[key]}
                      onChange={(e) =>
                        update({
                          options: g.options.map((v, n) =>
                            n === j
                              ? { ...v, [key]: key === 'extra' ? +e.target.value : e.target.value }
                              : v,
                          ),
                        })
                      }
                    />
                  </label>
                ))}
                <button
                  onClick={() =>
                    update({
                      options: g.options.filter((v) => v !== o),
                      defaults: g.defaults.filter((d) => d !== o.id),
                    })
                  }
                >
                  {translate('移除')}
                </button>
              </div>
            ))}
            <div className="row">
              <button
                className="secondary"
                disabled={g.options.length >= 10}
                onClick={() =>
                  update({
                    options: [
                      ...g.options,
                      { id: crypto.randomUUID().slice(0, 8), zh: '', en: '', extra: 0 },
                    ],
                  })
                }
              >
                {translate('添加选项')}
              </button>
              <label>
                {translate('默认项')}
                <select
                  value={g.defaults[0] ?? ''}
                  onChange={(e) => update({ defaults: e.target.value ? [e.target.value] : [] })}
                >
                  <option value="">{translate('不预选')}</option>
                  {g.options.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.zh}
                    </option>
                  ))}
                </select>
              </label>
              <button onClick={() => change(groups.filter((v) => v !== g))}>
                {translate('移除整组')}
              </button>
            </div>
          </div>
        )
      })}
      <button
        className="secondary"
        disabled={groups.length >= 5}
        onClick={() =>
          change([
            ...groups,
            {
              name: '做法',
              min: 0,
              max: 1,
              minKinds: 0,
              maxKinds: 1,
              perItem: 1,
              defaults: [],
              options: [{ id: 'onion', zh: '免葱', en: 'No onion', extra: 0 }],
            },
          ])
        }
      >
        {translate('添加选项组')}
      </button>
    </details>
  )
}
