'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { createClient } from '@/lib/supabase/client';
import { toast } from 'sonner';
import type { Contact, Tag, ContactTag } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Search,
  Plus,
  Upload,
  MoreHorizontal,
  Pencil,
  Trash2,
  Loader2,
  Users,
  ChevronLeft,
  ChevronRight,
  CheckSquare,
  Square,
  Minus,
  X,
} from 'lucide-react';
import { ContactForm } from '@/components/contacts/contact-form';
import { ContactDetailView } from '@/components/contacts/contact-detail-view';
import { ImportModal } from '@/components/contacts/import-modal';

const PAGE_SIZE = 100;

interface ContactWithTags extends Contact {
  tags?: Tag[];
}

export default function ContactsPage() {
  const supabase = createClient();

  const [contacts, setContacts] = useState<ContactWithTags[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [totalCount, setTotalCount] = useState(0);

  // Selection state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Modals
  const [formOpen, setFormOpen] = useState(false);
  const [editContact, setEditContact] = useState<Contact | null>(null);
  const [editContactTags, setEditContactTags] = useState<ContactTag[]>([]);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailContactId, setDetailContactId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Contact | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [deleteAllOpen, setDeleteAllOpen] = useState(false);
  const [deleteAllDeleting, setDeleteAllDeleting] = useState(false);
  const [tagsMap, setTagsMap] = useState<Record<string, Tag>>({});

  const fetchTags = useCallback(async () => {
    const { data } = await supabase.from('tags').select('*');
    if (data) {
      const map: Record<string, Tag> = {};
      data.forEach((t) => (map[t.id] = t));
      setTagsMap(map);
    }
  }, [supabase]);

  const fetchContacts = useCallback(async () => {
    setLoading(true);
    const from = page * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;

    let query = supabase
      .from('contacts')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(from, to);

    if (search.trim()) {
      const term = `%${search.trim()}%`;
      query = query.or(`name.ilike.${term},phone.ilike.${term},email.ilike.${term}`);
    }

    const { data, count, error } = await query;
    if (error) { toast.error('Failed to load contacts'); setLoading(false); return; }

    setTotalCount(count ?? 0);
    if (!data || data.length === 0) { setContacts([]); setLoading(false); return; }

    const contactIds = data.map((c) => c.id);
    const { data: contactTags } = await supabase
      .from('contact_tags').select('contact_id, tag_id').in('contact_id', contactIds);

    const tagsByContact: Record<string, string[]> = {};
    contactTags?.forEach((ct) => {
      if (!tagsByContact[ct.contact_id]) tagsByContact[ct.contact_id] = [];
      tagsByContact[ct.contact_id].push(ct.tag_id);
    });

    const enriched: ContactWithTags[] = data.map((c) => ({
      ...c,
      tags: (tagsByContact[c.id] ?? []).map((tid) => tagsMap[tid]).filter(Boolean),
    }));

    setContacts(enriched);
    setLoading(false);
    // Clear selections that are no longer on this page
    setSelectedIds((prev) => {
      const currentIds = new Set(enriched.map((c) => c.id));
      const next = new Set<string>();
      for (const id of prev) { if (currentIds.has(id)) next.add(id); }
      return next;
    });
  }, [supabase, page, search, tagsMap]);

  // Data loads: the fetchers flip a loading flag before awaiting Supabase,
  // which is the intended sync with an external system (same pattern as
  // pipelines/page.tsx).
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { fetchTags(); }, [fetchTags]);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { fetchContacts(); }, [fetchContacts]);

  // Selection helpers
  const allCurrentSelected = useMemo(
    () => contacts.length > 0 && contacts.every((c) => selectedIds.has(c.id)),
    [contacts, selectedIds]
  );
  const someSelected = useMemo(
    () => contacts.some((c) => selectedIds.has(c.id)) && !allCurrentSelected,
    [contacts, selectedIds, allCurrentSelected]
  );

  function toggleSelectAll() {
    if (allCurrentSelected) {
      // Deselect all on current page
      setSelectedIds((prev) => {
        const next = new Set(prev);
        contacts.forEach((c) => next.delete(c.id));
        return next;
      });
    } else {
      // Select all on current page
      setSelectedIds((prev) => {
        const next = new Set(prev);
        contacts.forEach((c) => next.add(c.id));
        return next;
      });
    }
  }

  function toggleSelect(id: string, e: React.MouseEvent) {
    e.stopPropagation();
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function clearSelection() {
    setSelectedIds(new Set());
  }

  // Bulk delete
  async function handleBulkDelete() {
    setBulkDeleting(true);
    const ids = [...selectedIds];
    const CHUNK = 50;
    let failed = 0;

    for (let i = 0; i < ids.length; i += CHUNK) {
      const { error } = await supabase
        .from('contacts').delete().in('id', ids.slice(i, i + CHUNK));
      if (error) failed += Math.min(CHUNK, ids.length - i);
    }

    setBulkDeleting(false);
    setBulkDeleteOpen(false);
    setSelectedIds(new Set());

    if (failed > 0) toast.error(`${failed} contacts failed to delete`);
    else toast.success(`${ids.length} contact${ids.length !== 1 ? 's' : ''} deleted`);
    fetchContacts();
  }

  // Single delete
  function openAddForm() { setEditContact(null); setEditContactTags([]); setFormOpen(true); }

  async function openEditForm(contact: Contact) {
    const { data } = await supabase.from('contact_tags').select('*').eq('contact_id', contact.id);
    setEditContact(contact); setEditContactTags(data ?? []); setFormOpen(true);
  }

  function openDetail(contactId: string) { setDetailContactId(contactId); setDetailOpen(true); }
  function confirmDelete(contact: Contact) { setDeleteTarget(contact); setDeleteConfirmOpen(true); }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    const { error } = await supabase.from('contacts').delete().eq('id', deleteTarget.id);
    if (error) toast.error('Failed to delete contact');
    else { toast.success('Contact deleted'); fetchContacts(); }
    setDeleting(false); setDeleteConfirmOpen(false); setDeleteTarget(null);
  }

  async function handleDeleteAll() {
    setDeleteAllDeleting(true);
    // Fetch all contact IDs for this user, then delete in chunks
    const { data: { session } } = await supabase.auth.getSession();
    const user = session?.user;
    if (!user) { setDeleteAllDeleting(false); return; }

    let deleted = 0;
    let hasMore = true;
    while (hasMore) {
      const { data, error } = await supabase
        .from('contacts')
        .select('id')
        .eq('user_id', user.id)
        .limit(200);
      if (error || !data || data.length === 0) { hasMore = false; break; }
      const ids = data.map((r) => r.id);
      const { error: delErr } = await supabase.from('contacts').delete().in('id', ids);
      if (delErr) { toast.error('Failed to delete some contacts'); break; }
      deleted += ids.length;
      if (ids.length < 200) hasMore = false;
    }

    setDeleteAllDeleting(false);
    setDeleteAllOpen(false);
    setSelectedIds(new Set());
    toast.success(`All ${deleted} contacts deleted`);
    fetchContacts();
  }

  const totalPages = Math.ceil(totalCount / PAGE_SIZE);
  const hasNext = page < totalPages - 1;
  const hasPrev = page > 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Contacts</h1>
          <p className="text-sm text-slate-400 mt-1">
            Manage your contact list.{totalCount > 0 && ` ${totalCount} total contacts.`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={() => setImportOpen(true)}
            className="border-slate-700 text-slate-300 hover:bg-slate-800">
            <Upload className="size-4" /> Import
          </Button>
          <Button onClick={openAddForm} className="bg-primary hover:bg-primary/90 text-primary-foreground">
            <Plus className="size-4" /> Add Contact
          </Button>
          {totalCount > 0 && (
            <Button
              variant="outline"
              onClick={() => setDeleteAllOpen(true)}
              className="border-red-800/60 text-red-400 hover:bg-red-950/40 hover:text-red-300 hover:border-red-700"
            >
              <Trash2 className="size-4" />
              Delete All
            </Button>
          )}
        </div>
      </div>

      {/* Search + Bulk action bar */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-48 max-w-sm">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-slate-500" />
          <Input value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(0); }}
            placeholder="Search by name, phone, or email..."
            className="pl-8 bg-slate-900 border-slate-700 text-white placeholder:text-slate-500"
          />
        </div>

        {/* Bulk action bar — appears when any selected */}
        {selectedIds.size > 0 && (
          <div className="flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 animate-in fade-in slide-in-from-bottom-1 duration-150">
            <span className="text-sm font-medium text-white">
              {selectedIds.size} selected
            </span>
            <div className="h-4 w-px bg-slate-700" />
            <Button
              variant="ghost"
              size="sm"
              onClick={toggleSelectAll}
              className="h-7 px-2 text-xs text-slate-300 hover:text-white hover:bg-slate-800"
            >
              {allCurrentSelected ? 'Deselect page' : 'Select page'}
            </Button>
            <Button
              size="sm"
              onClick={() => setBulkDeleteOpen(true)}
              className="h-7 px-3 text-xs bg-red-600 hover:bg-red-700 text-white"
            >
              <Trash2 className="size-3.5 mr-1" />
              Delete {selectedIds.size}
            </Button>
            <button
              onClick={clearSelection}
              className="text-slate-400 hover:text-white transition-colors"
            >
              <X className="size-4" />
            </button>
          </div>
        )}
      </div>

      {/* Table */}
      <div className="rounded-lg border border-slate-800 overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow className="border-slate-800 hover:bg-transparent">
              {/* Select all checkbox */}
              <TableHead className="w-10 pl-4">
                <button
                  onClick={toggleSelectAll}
                  className="flex items-center justify-center text-slate-400 hover:text-white transition-colors"
                  aria-label="Select all contacts on this page"
                >
                  {allCurrentSelected ? (
                    <CheckSquare className="size-4 text-primary" />
                  ) : someSelected ? (
                    <div className="size-4 rounded border-2 border-slate-500 flex items-center justify-center">
                      <Minus className="size-2.5 text-slate-400" />
                    </div>
                  ) : (
                    <Square className="size-4" />
                  )}
                </button>
              </TableHead>
              <TableHead className="text-slate-400">Name</TableHead>
              <TableHead className="text-slate-400">Phone</TableHead>
              <TableHead className="text-slate-400 hidden md:table-cell">Email</TableHead>
              <TableHead className="text-slate-400 hidden lg:table-cell">Company</TableHead>
              <TableHead className="text-slate-400 hidden md:table-cell">Tags</TableHead>
              <TableHead className="text-slate-400 hidden lg:table-cell">Created</TableHead>
              <TableHead className="text-slate-400 w-12" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow className="border-slate-800">
                <TableCell colSpan={8} className="text-center py-12">
                  <div className="flex flex-col items-center gap-2">
                    <Loader2 className="size-6 animate-spin text-primary" />
                    <p className="text-sm text-slate-500">Loading contacts...</p>
                  </div>
                </TableCell>
              </TableRow>
            ) : contacts.length === 0 ? (
              <TableRow className="border-slate-800">
                <TableCell colSpan={8} className="text-center py-12">
                  <div className="flex flex-col items-center gap-2">
                    <Users className="size-8 text-slate-600" />
                    <p className="text-sm text-slate-500">
                      {search ? 'No contacts match your search.' : 'No contacts yet.'}
                    </p>
                    {!search && (
                      <Button variant="outline" size="sm" onClick={openAddForm}
                        className="mt-2 border-slate-700 text-slate-300 hover:bg-slate-800">
                        <Plus className="size-3.5" /> Add your first contact
                      </Button>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ) : (
              contacts.map((contact) => {
                const isSelected = selectedIds.has(contact.id);
                return (
                  <TableRow
                    key={contact.id}
                    className={`border-slate-800 cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-primary/5 hover:bg-primary/10'
                        : 'hover:bg-slate-900/50'
                    }`}
                    onClick={() => openDetail(contact.id)}
                  >
                    {/* Checkbox cell */}
                    <TableCell className="pl-4 w-10" onClick={(e) => toggleSelect(contact.id, e)}>
                      {isSelected ? (
                        <CheckSquare className="size-4 text-primary" />
                      ) : (
                        <Square className="size-4 text-slate-600 hover:text-slate-400 transition-colors" />
                      )}
                    </TableCell>

                    <TableCell className="text-white font-medium">
                      {contact.name || <span className="text-slate-500 italic">Unnamed</span>}
                    </TableCell>
                    <TableCell className="text-slate-300 font-mono text-xs">{contact.phone}</TableCell>
                    <TableCell className="text-slate-400 hidden md:table-cell text-sm">
                      {contact.email || <span className="text-slate-600">-</span>}
                    </TableCell>
                    <TableCell className="text-slate-400 hidden lg:table-cell text-sm">
                      {contact.company || <span className="text-slate-600">-</span>}
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      <div className="flex flex-wrap gap-1">
                        {contact.tags && contact.tags.length > 0 ? (
                          contact.tags.slice(0, 3).map((tag) => (
                            <span key={tag.id}
                              className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium"
                              style={{ backgroundColor: tag.color + '20', color: tag.color }}>
                              {tag.name}
                            </span>
                          ))
                        ) : (
                          <span className="text-slate-600 text-xs">-</span>
                        )}
                        {contact.tags && contact.tags.length > 3 && (
                          <span className="text-[10px] text-slate-500">+{contact.tags.length - 3}</span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-slate-500 text-xs hidden lg:table-cell">
                      {new Date(contact.created_at).toLocaleDateString('en-US', {
                        month: 'short', day: 'numeric', year: 'numeric',
                      })}
                    </TableCell>
                    <TableCell>
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button variant="ghost" size="icon-sm"
                              className="text-slate-400 hover:text-white"
                              onClick={(e) => e.stopPropagation()} />
                          }
                        >
                          <MoreHorizontal className="size-4" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="bg-slate-900 border-slate-700">
                          <DropdownMenuItem
                            onClick={(e) => { e.stopPropagation(); openEditForm(contact); }}
                            className="text-slate-300 focus:bg-slate-800 focus:text-white">
                            <Pencil className="size-4" /> Edit
                          </DropdownMenuItem>
                          <DropdownMenuSeparator className="bg-slate-700" />
                          <DropdownMenuItem
                            variant="destructive"
                            onClick={(e) => { e.stopPropagation(); confirmDelete(contact); }}>
                            <Trash2 className="size-4" /> Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between">
          <p className="text-xs text-slate-500">
            Showing {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, totalCount)} of {totalCount}
          </p>
          <div className="flex items-center gap-1">
            <Button variant="outline" size="icon-sm" disabled={!hasPrev}
              onClick={() => setPage((p) => p - 1)}
              className="border-slate-700 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-30">
              <ChevronLeft className="size-4" />
            </Button>
            <span className="text-xs text-slate-400 px-2">Page {page + 1} of {totalPages}</span>
            <Button variant="outline" size="icon-sm" disabled={!hasNext}
              onClick={() => setPage((p) => p + 1)}
              className="border-slate-700 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-30">
              <ChevronRight className="size-4" />
            </Button>
          </div>
        </div>
      )}

      {/* Contact Form */}
      <ContactForm open={formOpen} onOpenChange={setFormOpen}
        contact={editContact} contactTags={editContactTags}
        onSaved={() => { fetchContacts(); fetchTags(); }} />

      {/* Contact Detail */}
      <ContactDetailView open={detailOpen} onOpenChange={setDetailOpen}
        contactId={detailContactId} onUpdated={fetchContacts} />

      {/* Import Modal */}
      <ImportModal open={importOpen} onOpenChange={setImportOpen} onImported={fetchContacts} />

      {/* Single Delete Confirmation */}
      <Dialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <DialogContent className="bg-slate-900 border-slate-700 text-slate-200 sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-white">Delete Contact</DialogTitle>
            <DialogDescription className="text-slate-400">
              Are you sure you want to delete{' '}
              <span className="text-slate-200 font-medium">
                {deleteTarget?.name || deleteTarget?.phone}
              </span>? This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="bg-slate-900 border-slate-700">
            <Button variant="outline" onClick={() => setDeleteConfirmOpen(false)}
              className="border-slate-700 text-slate-300 hover:bg-slate-800">Cancel</Button>
            <Button variant="destructive" onClick={handleDelete} disabled={deleting}>
              {deleting && <Loader2 className="size-4 animate-spin" />} Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk Delete Confirmation */}
      <Dialog open={bulkDeleteOpen} onOpenChange={setBulkDeleteOpen}>
        <DialogContent className="bg-slate-900 border-slate-700 text-slate-200 sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-white">Delete {selectedIds.size} Contacts</DialogTitle>
            <DialogDescription className="text-slate-400">
              This will permanently delete{' '}
              <span className="text-white font-semibold">{selectedIds.size} contacts</span>{' '}
              and all their associated data. This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="bg-slate-900 border-slate-700">
            <Button variant="outline" onClick={() => setBulkDeleteOpen(false)}
              disabled={bulkDeleting}
              className="border-slate-700 text-slate-300 hover:bg-slate-800">Cancel</Button>
            <Button variant="destructive" onClick={handleBulkDelete} disabled={bulkDeleting}>
              {bulkDeleting ? (
                <><Loader2 className="size-4 animate-spin" /> Deleting...</>
              ) : (
                <><Trash2 className="size-4" /> Delete {selectedIds.size}</>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete ALL Contacts */}
      <Dialog open={deleteAllOpen} onOpenChange={setDeleteAllOpen}>
        <DialogContent className="bg-slate-900 border-slate-700 text-slate-200 sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-white flex items-center gap-2">
              <Trash2 className="size-5 text-red-400" />
              Delete All Contacts
            </DialogTitle>
            <DialogDescription className="text-slate-400">
              This will permanently delete{' '}
              <span className="text-white font-semibold">all {totalCount} contacts</span>{' '}
              and all associated data (tags, notes, custom values, deals). This action{' '}
              <span className="text-red-400 font-semibold">cannot be undone</span>.
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-lg border border-red-500/20 bg-red-500/5 px-4 py-3 text-sm text-red-300">
            ⚠️ Conversations and broadcast history will be preserved, but contact links will be removed.
          </div>
          <DialogFooter className="bg-slate-900 border-slate-700">
            <Button variant="outline" onClick={() => setDeleteAllOpen(false)}
              disabled={deleteAllDeleting}
              className="border-slate-700 text-slate-300 hover:bg-slate-800">Cancel</Button>
            <Button
              onClick={handleDeleteAll}
              disabled={deleteAllDeleting}
              className="bg-red-600 hover:bg-red-700 text-white"
            >
              {deleteAllDeleting ? (
                <><Loader2 className="size-4 animate-spin" /> Deleting all...</>
              ) : (
                <><Trash2 className="size-4" /> Delete All {totalCount}</>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
