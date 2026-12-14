'use client';

import { useTranslations } from 'use-intl';

export const storeAI = process.env.MC_MAC_STORE === '1';

export default function AiConsent({ recipient, router, checked, onChange, disabled }: {
  recipient: string; router: boolean; checked: boolean; onChange: (value: boolean) => void; disabled: boolean;
}) {
  const t = useTranslations('settings.aiCard');
  return (
    <div style={{ display: 'grid', gap: 8, lineHeight: 1.5, overflowWrap: 'anywhere' }}>
      <div className="muted" style={{ fontSize: 14 }}>{t('sharedData')} {router && t('routing')}</div>
      <label style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <input type="checkbox" checked={checked} disabled={disabled || !recipient} onChange={(e) => onChange(e.target.checked)} />
        <span>{recipient ? t('allowTransfer', { recipient }) : t('enterRecipient')}</span>
      </label>
    </div>
  );
}
