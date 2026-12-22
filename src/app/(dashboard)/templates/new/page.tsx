import { TemplateBuilder } from '@/components/templates/template-builder';
import { emptyDraft } from '@/lib/templates/constants';
import { findLibraryTemplate, libraryTemplateToDraft } from '@/lib/templates/library';

export const metadata = { title: 'Create Template' };

export default async function NewTemplatePage({
  searchParams,
}: {
  searchParams: Promise<{ library?: string | string[] }>;
}) {
  const { library } = await searchParams;
  const key = Array.isArray(library) ? library[0] : library;
  const fromLibrary = key ? findLibraryTemplate(key) : undefined;
  const draft = fromLibrary ? libraryTemplateToDraft(fromLibrary) : emptyDraft();
  // key forces a fresh builder state when switching library templates.
  return <TemplateBuilder key={key ?? 'blank'} initialDraft={draft} />;
}
