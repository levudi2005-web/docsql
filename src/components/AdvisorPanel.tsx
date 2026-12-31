import { useMemo, useState } from 'react'
import { BrainCircuit, ShieldCheck, Sparkles } from 'lucide-react'
import { useI18n } from '../i18n'
import { adviseConversion, type AdvisorTopic } from '../model/advisor'
import type { ConversionResult } from '../model/types'

const topics: Array<{ id: AdvisorTopic; key: 'conv.ai.differences' | 'conv.ai.mapping' | 'conv.ai.risk' | 'conv.ai.replacement' | 'conv.ai.manual' }> = [
  { id: 'differences', key: 'conv.ai.differences' },
  { id: 'mapping', key: 'conv.ai.mapping' },
  { id: 'risk', key: 'conv.ai.risk' },
  { id: 'replacement', key: 'conv.ai.replacement' },
  { id: 'manual', key: 'conv.ai.manual' },
]

export function AdvisorPanel({ result }: { result: ConversionResult }) {
  const { t, lang } = useI18n()
  const [topic, setTopic] = useState<AdvisorTopic | null>(null)
  const response = useMemo(() => (topic ? adviseConversion(result, topic, lang) : null), [result, topic, lang])

  return (
    <section className="advisor-panel">
      <div className="advisor-head">
        <div className="advisor-icon"><BrainCircuit size={18} /></div>
        <div>
          <h3>{t('conv.aiTitle')}</h3>
          <p>{t('conv.aiSubtitle')}</p>
        </div>
        <span className="advisory-pill"><ShieldCheck size={11} /> {t('conv.ai.advisory')}</span>
      </div>
      <div className="advisor-topics">
        {topics.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`advisor-topic ${topic === item.id ? 'advisor-topic-active' : ''}`}
            onClick={() => setTopic(item.id)}
          >
            <Sparkles size={13} /> {t(item.key)}
          </button>
        ))}
      </div>
      {response ? (
        <div className="advisor-response">
          <h4>{response.title}</h4>
          <p className="advisor-intro">{response.intro}</p>
          <div className="advisor-points">
            {response.points.map((point, index) => (
              <article className="advisor-point" key={`${point.title}_${index}`}>
                <strong>{point.title}</strong>
                <p>{point.text}</p>
              </article>
            ))}
          </div>
          <p className="advisor-disclaimer"><ShieldCheck size={12} /> {response.disclaimer}</p>
        </div>
      ) : (
        <div className="advisor-empty"><Sparkles size={15} /> {t('conv.ai.choose')}</div>
      )}
    </section>
  )
}
