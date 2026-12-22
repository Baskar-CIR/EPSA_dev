import { useState, useEffect, useMemo } from "react";
import { collection, getDocs, getFirestore } from "firebase/firestore";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { PaginatedTableSkeleton } from "@/components/PaginatedTableSkeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { api } from "@/lib/api";
import { listUsers } from "@/services/userDirectory";
import { entitlementsApi } from "@/lib/entitlements";
import RichTextEditor from "@/components/RichTextEditor";
import { Eye, Send, Users, Mail, AlertTriangle, RefreshCcw, Search, Building2, X } from "lucide-react";

type SimpleUser = { id: string; firstName?: string; lastName?: string; email: string; organizationId?: string };
type Organization = { id: string; name: string };

export default function AdminUpdatesPage() {
  const [users, setUsers] = useState<SimpleUser[]>([]);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingBasicRecipients, setLoadingBasicRecipients] = useState(false);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [fromEmail, setFromEmail] = useState<string>("updates@epsa.app");
  const [fromName, setFromName] = useState<string>("EPSA Updates");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [selectedOrgId, setSelectedOrgId] = useState<string>("_all");

  // Dialog states
  const [previewDialogOpen, setPreviewDialogOpen] = useState(false);
  const [confirmDialogOpen, setConfirmDialogOpen] = useState(false);

  useEffect(() => {
    loadData();
  }, []);

  const loadData = async () => {
    setLoading(true);
    try {
      const db = getFirestore();
      
      // Load organizations
      const orgsSnap = await getDocs(collection(db, "organizations"));
      const orgsData: Organization[] = orgsSnap.docs
        .map((d) => ({
          id: d.id,
          name: (d.data() as any).name || 'Unnamed Organization',
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
      setOrganizations(orgsData);

      // Load users with organizationId
      const allUsers = await listUsers();
      const rows: SimpleUser[] = allUsers.map((data) => {
        return {
          id: data.docId,
          firstName: data.firstName,
          lastName: data.lastName,
          email: data.email,
          organizationId: data.organizationId || '',
        } as SimpleUser;
      }).filter(u => !!u.email);
      rows.sort((a, b) => a.email.localeCompare(b.email));
      setUsers(rows);
    } catch (e) {
      console.error(e);
      toast.error("Failed to load data");
    } finally {
      setLoading(false);
    }
  };

  // Get organization name by ID
  const getOrgName = (orgId: string): string => {
    if (!orgId) return 'No Organization';
    const org = organizations.find(o => o.id === orgId);
    return org?.name || 'Unknown Organization';
  };

  const filtered = useMemo(() => {
    let result = users;
    
    // Filter by organization
    if (selectedOrgId === "_none") {
      result = result.filter(u => !u.organizationId);
    } else if (selectedOrgId !== "_all") {
      result = result.filter(u => u.organizationId === selectedOrgId);
    }
    
    // Filter by search query
    const q = query.trim().toLowerCase();
    if (q) {
      result = result.filter(u =>
        (u.firstName || '').toLowerCase().includes(q) ||
        (u.lastName || '').toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q)
      );
    }
    
    return result;
  }, [users, query, selectedOrgId]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const start = (currentPage - 1) * pageSize;
  const end = start + pageSize;
  const paged = filtered.slice(start, end);

  const selectedCount = Object.values(selected).filter(Boolean).length;
  const selectedEmails = users.filter(u => selected[u.id]).map(u => u.email);

  /** email -> first name, so the backend can greet each recipient by name. */
  const recipientNames = (emails: string[]): Record<string, string> => {
    const byEmail = new Map(
      users.filter(u => u.firstName?.trim()).map(u => [u.email.toLowerCase(), u.firstName!.trim()])
    );
    return emails.reduce<Record<string, string>>((acc, email) => {
      const name = byEmail.get(email.toLowerCase());
      if (name) acc[email] = name;
      return acc;
    }, {});
  };

  const allPageSelected = paged.length > 0 && paged.every(u => selected[u.id]);
  const toggleAll = (checked: boolean) => {
    const next: Record<string, boolean> = { ...selected };
    if (checked) paged.forEach(u => { next[u.id] = true; });
    else paged.forEach(u => { next[u.id] = false; });
    setSelected(next);
  };

  const selectAllResults = () => {
    const next: Record<string, boolean> = { ...selected };
    filtered.forEach(u => { next[u.id] = true; });
    setSelected(next);
  };

  const clearSelection = () => setSelected({});

  const loadPlanChangeTemplate = () => {
    setSubject("Changes to your EPSA Basic plan from Monday 19 October");
    setMessage(
      `<p>Hi {{name}},</p>
<p>We're updating how map layers work on the EPSA <strong>Basic plan</strong>, starting <strong>Monday, 19 October 2026</strong>. You'll have more flexibility to choose the layers you need for your projects, with clear pricing for each group.</p>
<p>Nothing changes before 19 October, and this update does not affect Pro, Premium or Enterprise subscribers.</p>
<p><strong>What's changing?</strong></p>
<p>Today, the EPSA Basic plan includes all map layers. From 19 October, the 70 layers will be organised into four packs. You can choose the packs that best fit your work, and combine them as needed.</p>
<p><strong>Free</strong> &ndash; included with the Basic plan</p>
<p>Access to States, Counties and Parcels at no extra cost. These layers remain included automatically, so there's nothing you need to do.</p>
<p><strong>Explorer</strong> &ndash; $9/month</p>
<p>22 layers covering terrain, wetlands, flood zones, soils, land cover, federal and state habitat, and jurisdiction boundaries.</p>
<ul>
<li>12-month plan: $9/month ($108/year)</li>
<li>Annual upfront: $108/year</li>
<li>Single month: $12, with no commitment</li>
</ul>
<p><strong>Infrastructure</strong> &ndash; $99/month</p>
<p>29 layers covering transmission and distribution networks, substations, service territories, power plants, pipelines, oil, gas and water wells, mines and mineral resources, and FAA/FCC obstacles.</p>
<ul>
<li>12-month plan: $99/month ($1,188/year)</li>
<li>Annual upfront: $1,188/year</li>
<li>Single month: $119, with no commitment</li>
</ul>
<p><strong>Market Intelligence</strong> &ndash; $119/month</p>
<p>17 layers covering county sentiment analysis, energy communities, opportunity zones, state energy incentives, broadband and fibre, data centres, zoning, hazard risk and ASCE 7-22 wind speed.</p>
<ul>
<li>12-month plan: $119/month ($1,428/year)</li>
<li>Annual upfront: $1,428/year</li>
<li>Single month: $149, with no commitment</li>
</ul>
<p><strong>Choose what works for you</strong></p>
<p>You can combine any of the three paid packs and cancel each one independently. If you only need a particular set of layers for a short-term project, you can choose the single-month option without committing to a full year.</p>
<p>For ongoing use, the 12-month and annual upfront options offer better value than repeatedly purchasing single months.</p>
<p>Your report pricing stays exactly the same. These packs affect map layer access only.</p>
<p><strong>Prefer access to every layer?</strong></p>
<p>If you regularly work across multiple datasets, you may prefer a plan that includes everything without having to manage individual packs.</p>
<p>Pro, Premium and Enterprise include all map layers, plus Constraints map generation.</p>
<p>Until the end of <strong>23 October 2026</strong>, you can also get 25% off on annual billing. The discount applies to Pro and Premium annual plans only; it does not apply to map layer packs.</p>
<p><a href="https://epsa.app/upgrade">Upgrade to Pro or Premium and save 25% &rarr;</a></p>
<p><strong>What do you need to do?</strong></p>
<p>Nothing right now. Your current access remains unchanged until 19 October.</p>
<p>From that date, if you select a layer that isn't included in your packs, EPSA will show you which pack it belongs to and how much it costs. You can add the pack when you need it.</p>
<p>You'll also be able to browse all available layers and packs on the Layer Packs page in EPSA.</p>
<p>If you're unsure which packs best suit your projects, simply reply to this email. We'll be happy to help you find the right fit.</p>
<p>Thanks for being part of EPSA.</p>
<p>Best,<br/>The EPSA Team</p>`
    );
    toast.success("Loaded Basic plan change email draft");
  };

  const selectBasicPlanRecipients = async () => {
    setLoadingBasicRecipients(true);
    try {
      const data = await entitlementsApi.getEmailRecipients();
      const byEmail = new Map(users.map((u) => [u.email.toLowerCase(), u.id]));
      const next: Record<string, boolean> = {};
      let matched = 0;
      for (const recipient of data.recipients) {
        const id = byEmail.get(recipient.email.toLowerCase());
        if (id) {
          next[id] = true;
          matched += 1;
        }
      }
      setSelected(next);
      toast.success(`Selected ${matched} Basic users (${data.count} eligible after omissions)`);
    } catch (error) {
      console.error(error);
      toast.error("Failed to load Basic plan recipients");
    } finally {
      setLoadingBasicRecipients(false);
    }
  };

  const invertSelectionResults = () => {
    const next: Record<string, boolean> = { ...selected };
    filtered.forEach(u => { next[u.id] = !next[u.id]; });
    setSelected(next);
  };

  const wrapInEmailTemplate = (content: string): string => {
    return `
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
  <meta name="color-scheme" content="light only" />
  <meta name="supported-color-schemes" content="light" />
  <style type="text/css">
    body { margin: 0; padding: 0; -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
    table { border-collapse: collapse; mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
    img { border: 0; height: auto; line-height: 100%; outline: none; text-decoration: none; }
  </style>
</head>
<body style="margin: 0; padding: 0; font-family: Arial, Helvetica, sans-serif; font-size: 16px; line-height: 1.6; color: #333333; background-color: #f4f4f4;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #f4f4f4;">
    <tr>
      <td align="center" style="padding: 20px 0;">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="background-color: #ffffff; border-radius: 8px; box-shadow: 0 2px 8px rgba(0,0,0,0.1); max-width: 600px;">
          <tr>
            <td bgcolor="#2DA9DE" style="background-color: #2DA9DE; padding: 30px; text-align: center; border-radius: 8px 8px 0 0;">
              <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: bold;">
                <span style="color: #ffffff;">EPSA Updates</span>
              </h1>
            </td>
          </tr>
          <tr>
            <td style="padding: 40px 30px;">
              <div style="font-family: Arial, Helvetica, sans-serif; font-size: 16px; line-height: 1.6; color: #333333;">
                ${content}
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding: 20px 30px; background-color: #f9f9f9; border-radius: 0 0 8px 8px; text-align: center; border-top: 1px solid #e0e0e0;">
              <p style="margin: 0 0 10px 0; font-size: 14px; color: #666666;">This email was sent from EPSA Platform</p>
              <p style="margin: 0; font-size: 12px; color: #999999;">
                © ${new Date().getFullYear()} EPSA. All rights reserved.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
  };

  const processHtmlForEmail = (html: string): string => {
    let processedHtml = html;

    processedHtml = processedHtml.replace(
      /<mark data-color="([^"]+)"[^>]*>(.*?)<\/mark>/gs,
      '<span style="background-color: $1; padding: 2px 4px; border-radius: 2px;">$2</span>'
    );

    processedHtml = processedHtml.replace(
      /<mark>(.*?)<\/mark>/gs,
      '<span style="background-color: #ffeb3b; padding: 2px 4px; border-radius: 2px;">$1</span>'
    );

    processedHtml = processedHtml.replace(
      /<span style="color:\s*([^"]+)"[^>]*>(.*?)<\/span>/gs,
      '<span style="color: $1;">$2</span>'
    );
    
    processedHtml = processedHtml.replace(
      /<span[^>]*style="([^"]*)"[^>]*>(.*?)<\/span>/gs,
      (_match, styleContent, innerContent) => {
        return `<span style="${styleContent}">${innerContent}</span>`;
      }
    );

    processedHtml = processedHtml
      .replace(/<p([^>]*)>/g, (_match, attrs) => {
        const existingStyle = attrs.match(/style="([^"]*)"/);
        const baseStyle = 'margin: 0 0 16px 0; line-height: 1.6;';
        if (existingStyle) {
          return `<p${attrs.replace(/style="[^"]*"/, `style="${baseStyle} ${existingStyle[1]}"`)}>`
        }
        return `<p style="${baseStyle}"${attrs}>`;
      })
      .replace(/<h1>/g, '<h1 style="margin: 24px 0 16px 0; font-size: 32px; font-weight: bold; line-height: 1.3; color: #1a1a1a;">')
      .replace(/<h2>/g, '<h2 style="margin: 20px 0 12px 0; font-size: 24px; font-weight: bold; line-height: 1.3; color: #1a1a1a;">')
      .replace(/<h3>/g, '<h3 style="margin: 16px 0 8px 0; font-size: 20px; font-weight: bold; line-height: 1.3; color: #1a1a1a;">')
      .replace(/<strong>/g, '<strong style="font-weight: bold;">')
      .replace(/<em>/g, '<em style="font-style: italic;">')
      .replace(/<u>/g, '<u style="text-decoration: underline;">')
      .replace(/<s>/g, '<s style="text-decoration: line-through;">')
      .replace(/<code>/g, '<code style="background-color: #f4f4f4; padding: 2px 6px; border-radius: 3px; font-family: Courier, monospace; font-size: 14px;">')
      .replace(/<blockquote>/g, '<blockquote style="margin: 16px 0; padding: 12px 20px; border-left: 4px solid #2DA9DE; background-color: #f9f9f9; color: #666666; font-style: italic;">')
      .replace(/<ul>/g, '<ul style="margin: 12px 0; padding-left: 30px; list-style-type: disc;">')
      .replace(/<ol>/g, '<ol style="margin: 12px 0; padding-left: 30px; list-style-type: decimal;">')
      .replace(/<li>/g, '<li style="margin: 4px 0;">')
      .replace(/<a /g, '<a style="color: #2DA9DE; text-decoration: underline;" ')
      .replace(/<img\b([^>]*)>/gi, (_match, attrs) => {
        const srcMatch = String(attrs).match(/src=["']([^"']+)["']/i);
        if (!srcMatch) return _match;
        const altMatch = String(attrs).match(/alt=["']([^"']*)["']/i);
        const alt = altMatch ? altMatch[1] : '';
        const widthAttr = String(attrs).match(/\bwidth=["']([^"']+)["']/i);
        const styleWidth = String(attrs).match(/width:\s*([^;"']+)/i);
        const widthRaw = (widthAttr?.[1] || styleWidth?.[1] || '').trim();
        const widthCss = widthRaw
          ? /^\d+$/.test(widthRaw)
            ? `${widthRaw}px`
            : widthRaw
          : '100%';
        const widthHtml = widthRaw ? ` width="${widthCss}"` : '';
        return `<img src="${srcMatch[1]}" alt="${alt}"${widthHtml} style="width: ${widthCss}; max-width: 100%; height: auto; display: block; margin: 16px auto; border-radius: 8px;" />`;
      })
      .replace(/<hr\s*\/?>/g, '<hr style="border: none; border-top: 2px solid #e0e0e0; margin: 24px 0;" />');

    return processedHtml;
  };

  const handlePreview = () => {
    if (!subject.trim() || !message.trim()) {
      toast.error("Subject and message are required");
      return;
    }
    setPreviewDialogOpen(true);
  };

  const handleSendClick = () => {
    if (selectedEmails.length === 0) {
      toast.error("Select at least one recipient");
      return;
    }
    if (!subject.trim() || !message.trim()) {
      toast.error("Subject and message are required");
      return;
    }
    setConfirmDialogOpen(true);
  };

  const handleSend = async () => {
    setConfirmDialogOpen(false);
    setSending(true);
    
    try {
      const processedContent = processHtmlForEmail(message);
      const emailHtml = wrapInEmailTemplate(processedContent);

      const tempDiv = document.createElement('div');
      tempDiv.innerHTML = message;
      const images = tempDiv.getElementsByTagName('img');
      while (images.length > 0) {
        images[0].parentNode?.removeChild(images[0]);
      }
      const plainText = (tempDiv.textContent || tempDiv.innerText || '').trim();

      const res = await api.post("/admin/broadcast", {
        subject,
        html_content: emailHtml,
        plain_content: plainText || 'EPSA Updates',
        recipients: selectedEmails,
        recipient_names: recipientNames(selectedEmails),
        from_email: fromEmail,
        from_name: fromName,
      });

      const queued = Number(res.data.requested ?? res.data.queued ?? selectedEmails.length);

      toast.success(
        `Queued ${queued} email${queued === 1 ? '' : 's'} for delivery`
      );
      
      // Clear form after successful send
      setSubject("");
      setMessage("");
      setSelected({});
    } catch (e) {
      console.error(e);
      toast.error("Failed to send emails");
    } finally {
      setSending(false);
    }
  };

  const processedPreviewHtml = useMemo(() => {
    if (!message) return "";
    const processed = processHtmlForEmail(message);
    return wrapInEmailTemplate(processed);
  }, [message]);

  return (
    <Card className="w-full">
      <CardHeader className="pb-4">
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Send className="h-5 w-5" />
              Send Updates
            </CardTitle>
            <CardDescription>
              Compose and send announcement emails to users. Use{' '}
              <code className="rounded bg-muted px-1 py-0.5 text-xs">{'{{name}}'}</code> in the
              subject or body to greet each recipient by first name &mdash; it becomes
              &ldquo;there&rdquo; for anyone whose name we do not hold.
            </CardDescription>
          </div>
          <Button variant="outline" size="sm" onClick={loadData} disabled={loading}>
            <RefreshCcw className={`h-4 w-4 mr-2 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        {/* Email Composition */}
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="text-sm font-medium">From Email</label>
              <Select value={fromEmail} onValueChange={setFromEmail}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="updates@epsa.app">updates@epsa.app</SelectItem>
                  <SelectItem value="support@epsa.app">support@epsa.app</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-sm font-medium">From Name</label>
              <Input 
                value={fromName} 
                onChange={(e) => setFromName(e.target.value)} 
                placeholder="Sender name" 
              />
            </div>
            <div>
              <label className="text-sm font-medium">Subject *</label>
              <Input 
                value={subject} 
                onChange={(e) => setSubject(e.target.value)} 
                placeholder="Email subject line" 
              />
            </div>
          </div>
          
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-sm font-medium">Message *</label>
              <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                type="button"
                onClick={loadPlanChangeTemplate}
              >
                Load 10/19 plan-change draft
              </Button>
              <Button 
                variant="outline" 
                size="sm" 
                onClick={handlePreview}
                disabled={!message.trim()}
              >
                <Eye className="h-4 w-4 mr-2" />
                Preview Email
              </Button>
              </div>
            </div>
            <RichTextEditor 
              content={message} 
              onChange={setMessage} 
              placeholder="Write your update with formatting, images, and links..." 
            />
          </div>
        </div>

        {/* Recipient Selection */}
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-lg font-semibold flex items-center gap-2">
              <Users className="h-5 w-5" />
              Select Recipients
            </h3>
            <div className="flex items-center gap-2">
              <Badge variant="secondary" className="text-sm">
                {selectedCount} selected
              </Badge>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input 
                value={query} 
                onChange={(e) => { setQuery(e.target.value); setPage(1); }} 
                placeholder="Search by name or email" 
                className="pl-9"
              />
            </div>
            <Select value={selectedOrgId} onValueChange={(v) => { setSelectedOrgId(v); setPage(1); }}>
              <SelectTrigger className="w-[220px]">
                <Building2 className="h-4 w-4 mr-2 text-muted-foreground" />
                <SelectValue placeholder="Filter by organization" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="_all">All Organizations</SelectItem>
                <SelectItem value="_none">No Organization</SelectItem>
                {organizations.map(org => (
                  <SelectItem key={org.id} value={org.id}>{org.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={String(pageSize)} onValueChange={(v) => { setPageSize(parseInt(v, 10)); setPage(1); }}>
              <SelectTrigger className="w-[100px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="10">10</SelectItem>
                <SelectItem value="25">25</SelectItem>
                <SelectItem value="50">50</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Active organization filter indicator */}
          {selectedOrgId !== "_all" && (
            <div className="flex items-center gap-2">
              <Badge variant="outline" className="flex items-center gap-1 px-3 py-1">
                <Building2 className="h-3 w-3" />
                {selectedOrgId === "_none" ? "No Organization" : getOrgName(selectedOrgId)}
                <button
                  onClick={() => setSelectedOrgId("_all")}
                  className="ml-1 hover:bg-muted rounded-full p-0.5"
                >
                  <X className="h-3 w-3" />
                </button>
              </Badge>
              <span className="text-sm text-muted-foreground">
                {filtered.length} user{filtered.length !== 1 ? 's' : ''} in this organization
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void selectBasicPlanRecipients()}
              disabled={loadingBasicRecipients || loading}
            >
              {loadingBasicRecipients ? "Loading Basic recipients…" : "Select Basic (minus omissions)"}
            </Button>
            <Button variant="outline" size="sm" onClick={selectAllResults}>
              Select all {filtered.length} results
            </Button>
            <Button variant="outline" size="sm" onClick={invertSelectionResults}>
              Invert
            </Button>
            <Button variant="outline" size="sm" onClick={clearSelection}>
              Clear All
            </Button>
          </div>

            <div className="rounded-md border max-h-[400px] overflow-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[48px]">
                      <Checkbox 
                        checked={allPageSelected} 
                        onCheckedChange={(v) => toggleAll(!!v)} 
                        aria-label="Select all on page" 
                        disabled={loading}
                      />
                    </TableHead>
                    <TableHead>Name</TableHead>
                    <TableHead>Email</TableHead>
                    <TableHead>Organization</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {loading ? (
                    <PaginatedTableSkeleton rows={pageSize} columns={4} />
                  ) : paged.length > 0 ? (
                    paged.map(u => (
                      <TableRow key={u.id} className={selected[u.id] ? "bg-primary/5" : ""}>
                        <TableCell>
                          <Checkbox 
                            checked={!!selected[u.id]} 
                            onCheckedChange={(v) => setSelected({ ...selected, [u.id]: !!v })} 
                          />
                        </TableCell>
                        <TableCell className="font-medium">
                          {`${u.firstName || ''} ${u.lastName || ''}`.trim() || '—'}
                        </TableCell>
                        <TableCell className="text-muted-foreground">{u.email}</TableCell>
                        <TableCell>
                          {u.organizationId ? (
                            <Badge variant="secondary" className="text-xs">
                              {getOrgName(u.organizationId)}
                            </Badge>
                          ) : (
                            <span className="text-muted-foreground text-xs">—</span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))
                  ) : (
                    <TableRow>
                      <TableCell colSpan={4} className="text-center py-8 text-muted-foreground">
                        No users found
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
        </div>
      </CardContent>
      <CardFooter className="flex flex-col sm:flex-row justify-between gap-4 border-t pt-4">
        <div className="text-sm text-muted-foreground">
          {selectedCount} recipient{selectedCount !== 1 ? 's' : ''} selected • 
          Page {currentPage} of {totalPages} • 
          {filtered.length} total users
        </div>
        <div className="flex items-center gap-2">
          <Button 
            variant="outline" 
            onClick={() => setPage(p => Math.max(1, p - 1))} 
            disabled={loading || currentPage <= 1}
          >
            Previous
          </Button>
          <Button 
            variant="outline" 
            onClick={() => setPage(p => Math.min(totalPages, p + 1))} 
            disabled={loading || currentPage >= totalPages}
          >
            Next
          </Button>
          <Button 
            onClick={handleSendClick} 
            disabled={sending || selectedCount === 0}
            className="min-w-[120px]"
          >
            {sending ? (
              "Sending..."
            ) : (
              <>
                <Mail className="h-4 w-4 mr-2" />
                Send Email
              </>
            )}
          </Button>
        </div>
      </CardFooter>

      {/* Preview Dialog */}
      <Dialog open={previewDialogOpen} onOpenChange={setPreviewDialogOpen}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-hidden flex flex-col">
          <DialogHeader>
            <DialogTitle>Email Preview</DialogTitle>
            <DialogDescription>
              This is how the email will appear to recipients
            </DialogDescription>
          </DialogHeader>
          <div className="flex-1 overflow-auto border rounded-md bg-white">
            <iframe
              title="Email preview"
              className="min-h-[400px] w-full border-0 bg-white"
              style={{ colorScheme: 'light' }}
              sandbox="allow-same-origin"
              srcDoc={processedPreviewHtml}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPreviewDialogOpen(false)}>
              Close
            </Button>
            <Button onClick={() => {
              setPreviewDialogOpen(false);
              handleSendClick();
            }}>
              <Send className="h-4 w-4 mr-2" />
              Send Email
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Send Confirmation Dialog */}
      <AlertDialog open={confirmDialogOpen} onOpenChange={setConfirmDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-orange-500" />
              Confirm Email Broadcast
            </AlertDialogTitle>
            <AlertDialogDescription className="space-y-3">
              <p>You are about to send an email to <strong>{selectedCount} recipient{selectedCount !== 1 ? 's' : ''}</strong>.</p>
              <div className="bg-muted p-3 rounded-md space-y-1">
                <p><strong>Subject:</strong> {subject}</p>
                <p><strong>From:</strong> {fromName} &lt;{fromEmail}&gt;</p>
              </div>
              <p className="text-orange-600">This action cannot be undone. Please verify the recipients and content before proceeding.</p>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleSend}>
              <Send className="h-4 w-4 mr-2" />
              Send to {selectedCount} Recipients
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
