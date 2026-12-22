import { TemplateEditLoader } from '@/components/templates/template-edit-loader';

export const metadata = { title: 'Edit Template' };

export default async function EditTemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <TemplateEditLoader id={id} />;
}
