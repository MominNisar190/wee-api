import { TemplateManager } from '@/components/settings/template-manager';

export const metadata = { title: 'Templates' };

export default function TemplatesPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Templates</h1>
        <p className="mt-1 text-sm text-slate-400">
          Manage your WhatsApp message templates. Sync from Meta to keep your approved templates up to date.
        </p>
      </div>
      <TemplateManager />
    </div>
  );
}
