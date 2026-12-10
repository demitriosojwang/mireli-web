'use client';

import { useState } from 'react';
import {
  Dialog,
  DialogContent,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import {
  ShieldCheck,
  FileCheck,
  Upload,
  Calendar,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Car,
  FileText,
  CreditCard,
  Award,
  ChevronRight,
  ChevronLeft,
  X,
  Camera,
  Check,
  Building2,
  Lock,
} from 'lucide-react';
import { cn } from '@/lib/utils';

export type DocUploadItem = {
  type: string;
  name: string;
  shortName: string;
  category: 'identity' | 'vetting' | 'vehicle';
  authority: string;
  validityPeriod: string;
  verificationPurpose: string;
  description: string;
  docNumber: string;
  expiryDate: string;
  fileName: string | null;
  status: 'pending' | 'verified' | 'rejected' | 'not_uploaded';
};

const INITIAL_LEGAL_DOCS: DocUploadItem[] = [
  // Group 1: Identity & Driver Credentials
  {
    type: 'national_id',
    name: 'National ID or Valid Passport',
    shortName: 'National ID / Passport',
    category: 'identity',
    authority: 'Ministry of Interior / Immigration',
    validityPeriod: 'Permanent',
    verificationPurpose: 'Legal identity and citizenship verification.',
    description: 'Kenyan National Identity Card or valid East African passport',
    docNumber: '28491023',
    expiryDate: '2035-01-01',
    fileName: 'national_id_front_back.pdf',
    status: 'verified',
  },
  {
    type: 'driving_license',
    name: 'Kenyan Driving License (DL)',
    shortName: 'Driving License (Class B/C/E)',
    category: 'identity',
    authority: 'NTSA (TIMS / eCitizen)',
    validityPeriod: '1 or 3 Years',
    verificationPurpose: 'Class B / C / E with PSV endorsement.',
    description: 'Class B / C / E with endorsement for Public Service Vehicles',
    docNumber: 'DL-7890124',
    expiryDate: '2027-05-14',
    fileName: 'smart_dl_ntsa.pdf',
    status: 'verified',
  },

  // Group 2: Public Safety & Statutory Vetting
  {
    type: 'ntsa_badge',
    name: 'NTSA PSV Driver Badge / License',
    shortName: 'NTSA PSV Badge',
    category: 'vetting',
    authority: 'NTSA',
    validityPeriod: 'Annual (1 Year)',
    verificationPurpose: 'Official statutory authorization to carry paying passengers.',
    description: 'Mandatory annual PSV license badge issued under Traffic Act Cap 403',
    docNumber: 'PSV-B-9982-2026',
    expiryDate: '2027-03-20',
    fileName: 'psv_badge_2026.pdf',
    status: 'verified',
  },
  {
    type: 'good_conduct',
    name: 'Certificate of Good Conduct',
    shortName: 'DCI Police Clearance',
    category: 'vetting',
    authority: 'Directorate of Criminal Investigations (DCI)',
    validityPeriod: '12 Months',
    verificationPurpose: 'Criminal record check (ensuring no history of assault, theft, or violent crime).',
    description: 'Criminal background clearance certificate issued via eCitizen DCI portal',
    docNumber: 'PCC-2026-44109',
    expiryDate: '2027-02-15',
    fileName: 'dci_good_conduct.pdf',
    status: 'verified',
  },

  // Group 3: Vehicle Compliance & Custody
  {
    type: 'psv_insurance',
    name: 'Commercial PSV Comprehensive Insurance',
    shortName: 'PSV Passenger Insurance',
    category: 'vehicle',
    authority: 'Registered Kenyan Underwriter',
    validityPeriod: '12 Months',
    verificationPurpose: 'Covers motor third-party property damage and passenger bodily injury/death.',
    description: 'Commercial motor passenger liability policy with active passenger cover rider',
    docNumber: 'INS-JUB-99482',
    expiryDate: '2026-12-31',
    fileName: 'commercial_psv_insurance.pdf',
    status: 'verified',
  },
  {
    type: 'inspection_cert',
    name: 'NTSA Motor Vehicle Inspection Sticker',
    shortName: 'NTSA Inspection Sticker',
    category: 'vehicle',
    authority: 'NTSA Motor Vehicle Inspection Unit',
    validityPeriod: 'Annual (1 Year)',
    verificationPurpose: 'Roadworthiness verification (brakes, tyres, speed governor, seatbelts).',
    description: 'Annual mechanical roadworthiness test certificate and windscreen sticker',
    docNumber: 'INSP-MOM-2026-88',
    expiryDate: '2026-11-30',
    fileName: 'inspection_report_kda412m.pdf',
    status: 'verified',
  },
  {
    type: 'logbook',
    name: 'Logbook or Certified Owner Lease Agreement',
    shortName: 'Logbook / Lease Contract',
    category: 'vehicle',
    authority: 'NTSA (TIMS) / Commissioner for Oaths',
    validityPeriod: 'Permanent / Contract Duration',
    verificationPurpose: 'Proof that the driver has legal custody and authorization to operate the vehicle.',
    description: 'Official NTSA vehicle logbook or notarized agreement authorizing commercial use',
    docNumber: 'LB-KDA-412M',
    expiryDate: '2030-01-01',
    fileName: 'logbook_kda412m.pdf',
    status: 'verified',
  },
];

interface DriverOnboardingModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  driverName?: string;
  driverId?: string;
}

export function DriverOnboardingModal({
  open,
  onOpenChange,
  driverName = 'Patrick',
  driverId = 'dp-u-patrick',
}: DriverOnboardingModalProps) {
  const [docs, setDocs] = useState<DocUploadItem[]>(INITIAL_LEGAL_DOCS);
  const [activeDocType, setActiveDocType] = useState<string | null>(null);
  const [uploadNumber, setUploadNumber] = useState('');
  const [uploadExpiry, setUploadExpiry] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [storageConfigured, setStorageConfigured] = useState(true);
  const { toast } = useToast();

  const selectedDoc = docs.find(d => d.type === activeDocType);
  const verifiedCount = docs.filter(d => d.status === 'verified').length;
  const isAllVerified = verifiedCount === docs.length;

  function openDocument(doc: DocUploadItem) {
    setActiveDocType(doc.type);
    setUploadNumber(doc.docNumber);
    setUploadExpiry(doc.expiryDate);
    setSelectedFile(null);
    // Refresh storage status each time the sheet opens.
    void fetch('/api/drivers/documents?driverId=' + encodeURIComponent(driverId))
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (data && typeof data.storageConfigured === 'boolean') {
          setStorageConfigured(data.storageConfigured);
        }
      })
      .catch(() => undefined);
  }

  async function handleUpload() {
    if (!uploadNumber || !uploadExpiry) {
      toast({
        title: 'Missing Required Fields',
        description: 'Please input the document serial number and official expiry date.',
        variant: 'destructive',
      });
      return;
    }
    if (!selectedFile) {
      toast({
        title: 'Scan Required',
        description: 'Attach a photo or PDF of the document before submitting.',
        variant: 'destructive',
      });
      return;
    }

    setIsUploading(true);

    try {
      // One call: metadata + the scan itself, via multipart to our API which
      // forwards to object storage (presigned, private) and records the key.
      const form = new FormData();
      form.append('file', selectedFile);
      form.append('driverProfileId', driverId);
      form.append('type', activeDocType ?? '');
      form.append('documentNumber', uploadNumber);
      form.append('expiryDate', uploadExpiry);

      const res = await fetch('/api/drivers/documents/upload', {
        method: 'POST',
        body: form,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || `Upload failed (HTTP ${res.status})`);
      }

      setDocs(prev =>
        prev.map(d =>
          d.type === activeDocType
            ? {
                ...d,
                docNumber: uploadNumber,
                expiryDate: uploadExpiry,
                fileName: body.document?.fileName ?? selectedFile.name,
                status: 'pending',
              }
            : d
        )
      );

      toast({
        title: 'Document Submitted for Compliance Review',
        description: `${selectedDoc?.shortName} stored securely. Compliance audit team reviews within 2 hours.`,
      });

      setActiveDocType(null);
      setSelectedFile(null);
    } catch (err) {
      toast({
        title: 'Submission Failed',
        description: err instanceof Error ? err.message : 'Unable to reach document storage. Please retry.',
        variant: 'destructive',
      });
    } finally {
      setIsUploading(false);
    }
  }

  const identityDocs = docs.filter(d => d.category === 'identity');
  const vettingDocs = docs.filter(d => d.category === 'vetting');
  const vehicleDocs = docs.filter(d => d.category === 'vehicle');

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="sm:max-w-md w-full max-h-[92vh] h-[92vh] flex flex-col p-0 gap-0 overflow-hidden bg-[#F2F2F7] dark:bg-[#000000] border border-black/[0.08] dark:border-white/[0.12] rounded-t-[28px] sm:rounded-[28px] shadow-2xl">
        {/* iOS Drag Handle */}
        <div className="pt-2.5 pb-1 flex justify-center shrink-0">
          <div className="w-9 h-1 rounded-full bg-black/20 dark:bg-white/20" />
        </div>

        {/* View Switcher: List Overview vs Focused Document Sheet */}
        {activeDocType === null ? (
          /* ========================================================= */
          /* VIEW 1: iOS Inset Grouped Document Checklist Overview     */
          /* ========================================================= */
          <div className="flex-1 overflow-y-auto px-4 pb-8 space-y-5">
            {/* Top iOS Navigation Bar */}
            <div className="flex items-center justify-between pt-1">
              <div>
                <span className="text-[11px] font-semibold tracking-wider uppercase text-[#8E8E93] dark:text-[#98989D]">
                  Statutory Compliance
                </span>
                <h2 className="text-[24px] font-bold tracking-tight text-foreground leading-tight">
                  Driver Vetting & KYD
                </h2>
              </div>
              <button
                onClick={() => onOpenChange(false)}
                className="w-8 h-8 rounded-full bg-[#767680]/15 dark:bg-[#767680]/30 flex items-center justify-center text-[#8E8E93] hover:text-foreground transition-colors ios-btn"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Apple Hero Status Card */}
            <div className="rounded-[20px] bg-white dark:bg-[#1C1C1E] p-4 border border-black/[0.06] dark:border-white/[0.08] shadow-[0_2px_12px_rgba(0,0,0,0.03)] space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-[14px] bg-[#34C759]/15 border border-[#34C759]/30 flex items-center justify-center text-[#34C759]">
                    <ShieldCheck className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="text-[17px] font-bold text-foreground tracking-tight">
                      {isAllVerified ? 'Fully Authorized Driver' : 'Compliance in Progress'}
                    </div>
                    <div className="text-[13px] text-[#8E8E93] dark:text-[#98989D]">
                      {verifiedCount} of {docs.length} statutory requirements cleared
                    </div>
                  </div>
                </div>
                <span className="text-[12px] font-bold px-2.5 py-1 rounded-full bg-[#34C759]/15 text-[#34C759] border border-[#34C759]/30">
                  {verifiedCount}/{docs.length}
                </span>
              </div>

              {/* Dispatch Queue Eligibility Status */}
              <div className="pt-2 border-t border-black/[0.04] dark:border-white/[0.06] flex items-center justify-between text-[12px]">
                <span className="text-[#8E8E93] font-medium flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-[#34C759]" /> Terminus Dispatch Queue
                </span>
                <span className="font-semibold text-[#34C759] flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" /> ACTIVE & ELIGIBLE
                </span>
              </div>
            </div>

            {/* Statutory Advisory Note */}
            <div className="p-3 rounded-[16px] bg-[#FF9500]/10 border border-[#FF9500]/25 text-[12px] text-[#FF9500] leading-relaxed flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <span className="font-semibold text-foreground">NTSA TNC Regulations 2022: </span>
                Drivers operating on the Mombasa SGR corridor must maintain active DCI Good Conduct, NTSA PSV Badges, and PSV Insurance. Expired certificates trigger automatic dispatch lock.
              </div>
            </div>

            {/* Group 1: Identity & Driver Credentials */}
            <div>
              <div className="text-[12px] font-semibold uppercase tracking-wider text-[#8E8E93] dark:text-[#98989D] px-3 mb-1.5">
                Identity & Driver Credentials
              </div>
              <div className="rounded-[18px] bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] shadow-[0_1px_4px_rgba(0,0,0,0.02)] overflow-hidden">
                {identityDocs.map((doc, idx) => (
                  <DocRowItem
                    key={doc.type}
                    doc={doc}
                    isLast={idx === identityDocs.length - 1}
                    icon={doc.type === 'national_id' ? <CreditCard className="w-4 h-4 text-[#007AFF]" /> : <Car className="w-4 h-4 text-[#007AFF]" />}
                    iconBg="bg-[#007AFF]/12"
                    onClick={() => openDocument(doc)}
                  />
                ))}
              </div>
            </div>

            {/* Group 2: Public Safety & Statutory Vetting */}
            <div>
              <div className="text-[12px] font-semibold uppercase tracking-wider text-[#8E8E93] dark:text-[#98989D] px-3 mb-1.5">
                Public Safety & Statutory Vetting
              </div>
              <div className="rounded-[18px] bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] shadow-[0_1px_4px_rgba(0,0,0,0.02)] overflow-hidden">
                {vettingDocs.map((doc, idx) => (
                  <DocRowItem
                    key={doc.type}
                    doc={doc}
                    isLast={idx === vettingDocs.length - 1}
                    icon={doc.type === 'ntsa_badge' ? <Award className="w-4 h-4 text-[#AF52DE]" /> : <FileCheck className="w-4 h-4 text-[#AF52DE]" />}
                    iconBg="bg-[#AF52DE]/12"
                    onClick={() => openDocument(doc)}
                  />
                ))}
              </div>
            </div>

            {/* Group 3: Vehicle Compliance & Custody */}
            <div>
              <div className="text-[12px] font-semibold uppercase tracking-wider text-[#8E8E93] dark:text-[#98989D] px-3 mb-1.5">
                Vehicle Roadworthiness & Custody
              </div>
              <div className="rounded-[18px] bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] shadow-[0_1px_4px_rgba(0,0,0,0.02)] overflow-hidden">
                {vehicleDocs.map((doc, idx) => (
                  <DocRowItem
                    key={doc.type}
                    doc={doc}
                    isLast={idx === vehicleDocs.length - 1}
                    icon={doc.type === 'psv_insurance' ? <ShieldCheck className="w-4 h-4 text-[#FF9500]" /> : doc.type === 'inspection_cert' ? <CheckCircle2 className="w-4 h-4 text-[#FF9500]" /> : <FileText className="w-4 h-4 text-[#FF9500]" />}
                    iconBg="bg-[#FF9500]/12"
                    onClick={() => openDocument(doc)}
                  />
                ))}
              </div>
            </div>
          </div>
        ) : (
          /* ========================================================= */
          /* VIEW 2: Dedicated iOS Document Inspection & Upload View   */
          /* ========================================================= */
          selectedDoc && (
            <div className="flex-1 flex flex-col justify-between overflow-y-auto px-4 pb-6 space-y-4">
              <div className="space-y-4">
                {/* Back Button & Navigation Bar */}
                <div className="flex items-center justify-between pt-1">
                  <button
                    onClick={() => setActiveDocType(null)}
                    className="flex items-center gap-1 text-[#007AFF] text-[16px] font-semibold hover:opacity-80 transition-opacity ios-btn -ml-1"
                  >
                    <ChevronLeft className="w-5 h-5" /> All Documents
                  </button>
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        'text-[11px] font-semibold px-2.5 py-0.5 rounded-full border',
                        selectedDoc.status === 'verified'
                          ? 'border-[#34C759]/30 bg-[#34C759]/12 text-[#34C759]'
                          : selectedDoc.status === 'pending'
                            ? 'border-[#FF9500]/30 bg-[#FF9500]/12 text-[#FF9500]'
                            : 'border-red-500/30 bg-red-50 text-red-700'
                      )}
                    >
                      {selectedDoc.status === 'verified' ? '✓ VERIFIED' : selectedDoc.status === 'pending' ? '⏳ UNDER REVIEW' : 'REQUIRED'}
                    </span>
                    <button
                      onClick={() => onOpenChange(false)}
                      className="w-8 h-8 rounded-full bg-[#767680]/15 dark:bg-[#767680]/30 flex items-center justify-center text-[#8E8E93] hover:text-foreground transition-colors ios-btn"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Document Title Header */}
                <div>
                  <h3 className="text-[22px] font-bold tracking-tight text-foreground leading-snug">
                    {selectedDoc.name}
                  </h3>
                  <p className="text-[13px] text-[#8E8E93] dark:text-[#98989D] mt-0.5">
                    {selectedDoc.description}
                  </p>
                </div>

                {/* Statutory Matrix Card */}
                <div className="rounded-[18px] bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] shadow-[0_1px_4px_rgba(0,0,0,0.02)] p-4 space-y-3">
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div>
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-[#8E8E93] block">
                        Issuing Authority
                      </span>
                      <span className="font-semibold text-foreground mt-0.5 block">
                        {selectedDoc.authority}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-[#8E8E93] block">
                        Statutory Validity
                      </span>
                      <span className="font-semibold text-foreground mt-0.5 block">
                        {selectedDoc.validityPeriod}
                      </span>
                    </div>
                  </div>
                  <div className="pt-2.5 border-t border-black/[0.04] dark:border-white/[0.06] text-xs">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[#8E8E93] block">
                      Verification Purpose
                    </span>
                    <p className="text-[#3C3C43] dark:text-[#EBEBF5] mt-0.5 leading-relaxed font-normal">
                      {selectedDoc.verificationPurpose}
                    </p>
                  </div>
                </div>

                {/* iOS Form Inset Group */}
                <div>
                  <div className="text-[12px] font-semibold uppercase tracking-wider text-[#8E8E93] px-3 mb-1.5">
                    Certificate Details
                  </div>
                  <div className="rounded-[18px] bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] shadow-[0_1px_4px_rgba(0,0,0,0.02)] overflow-hidden">
                    <div className="p-3.5 flex items-center justify-between border-b border-black/[0.06] dark:border-white/[0.08]">
                      <Label className="text-[14px] font-medium text-foreground shrink-0 w-32">
                        Serial / Number
                      </Label>
                      <Input
                        value={uploadNumber}
                        onChange={e => setUploadNumber(e.target.value)}
                        placeholder="e.g. PCC-2026-44109"
                        className="h-8 text-right font-mono text-[13px] border-none shadow-none focus-visible:ring-0 p-0 text-foreground placeholder:text-[#8E8E93]"
                      />
                    </div>
                    <div className="p-3.5 flex items-center justify-between">
                      <Label className="text-[14px] font-medium text-foreground shrink-0 w-32">
                        Expiry Date
                      </Label>
                      <Input
                        type="date"
                        value={uploadExpiry}
                        onChange={e => setUploadExpiry(e.target.value)}
                        className="h-8 text-right text-[13px] border-none shadow-none focus-visible:ring-0 p-0 text-foreground"
                      />
                    </div>
                  </div>
                </div>

                {/* Upload & Document Preview — real file picker */}
                <div>
                  <div className="text-[12px] font-semibold uppercase tracking-wider text-[#8E8E93] px-3 mb-1.5">
                    Document Scan / Photo
                  </div>
                  <label
                    className={cn(
                      'block rounded-[18px] bg-white dark:bg-[#1C1C1E] border-2 border-dashed p-5 text-center space-y-2 transition-colors',
                      storageConfigured
                        ? 'border-black/[0.1] dark:border-white/[0.12] cursor-pointer hover:bg-black/[0.02] dark:hover:bg-white/[0.02] active:bg-black/[0.05] ios-btn'
                        : 'border-black/[0.06] dark:border-white/[0.08] opacity-60',
                    )}
                  >
                    <input
                      type="file"
                      accept="application/pdf,image/jpeg,image/png,image/webp,image/heic"
                      className="hidden"
                      disabled={!storageConfigured || isUploading}
                      onChange={e => {
                        const f = e.target.files?.[0] ?? null;
                        if (f && f.size > 10 * 1024 * 1024) {
                          toast({
                            title: 'File Too Large',
                            description: 'The scan must be 10 MB or smaller.',
                            variant: 'destructive',
                          });
                          e.target.value = '';
                          return;
                        }
                        setSelectedFile(f);
                      }}
                    />
                    <div className="w-10 h-10 rounded-full bg-[#007AFF]/10 flex items-center justify-center text-[#007AFF] mx-auto">
                      {selectedFile ? <FileText className="w-5 h-5" /> : <Camera className="w-5 h-5" />}
                    </div>
                    <div className="text-[14px] font-semibold text-foreground">
                      {selectedFile?.name ?? selectedDoc.fileName ?? 'Capture or Upload Document'}
                    </div>
                    {selectedFile ? (
                      <p className="text-[11px] text-[#34C759] font-medium">
                        {(selectedFile.size / 1024 / 1024).toFixed(1)} MB attached — tap to change
                      </p>
                    ) : (
                      <p className="text-[11px] text-[#8E8E93] max-w-xs mx-auto">
                        {storageConfigured
                          ? 'PDF or photo, up to 10 MB. Ensure official stamps, seal, and expiry dates are clear and fully legible without glare.'
                          : 'Document storage is not configured on this deployment — the scan cannot be attached yet.'}
                      </p>
                    )}
                  </label>
                </div>
              </div>

              {/* Action Button */}
              <div className="pt-2">
                <Button
                  onClick={handleUpload}
                  disabled={isUploading || !storageConfigured}
                  className="w-full h-12 rounded-[14px] font-semibold bg-[#007AFF] hover:bg-[#007AFF]/90 active:scale-[0.98] text-white text-[16px] transition-all shadow-[0_2px_10px_rgba(0,122,255,0.3)] ios-btn"
                >
                  <Upload className="w-4 h-4 mr-2" />
                  {isUploading ? 'Submitting...' : selectedDoc.status === 'verified' ? 'Update & Re-Verify' : 'Submit for Compliance Audit'}
                </Button>
              </div>
            </div>
          )
        )}
      </DialogContent>
    </Dialog>
  );
}

function DocRowItem({
  doc,
  isLast,
  icon,
  iconBg,
  onClick,
}: {
  doc: DocUploadItem;
  isLast: boolean;
  icon: React.ReactNode;
  iconBg: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        'w-full text-left p-3.5 flex items-center justify-between transition-colors hover:bg-black/[0.02] dark:hover:bg-white/[0.02] active:bg-black/[0.05] ios-btn',
        !isLast && 'border-b border-black/[0.06] dark:border-white/[0.08]'
      )}
    >
      <div className="flex items-center gap-3 min-w-0 pr-2">
        <div className={cn('w-9 h-9 rounded-[10px] flex items-center justify-center shrink-0', iconBg)}>
          {icon}
        </div>
        <div className="min-w-0">
          <div className="text-[15px] font-semibold text-foreground truncate">
            {doc.shortName}
          </div>
          <div className="text-[12px] text-[#8E8E93] dark:text-[#98989D] truncate mt-0.5">
            {doc.authority} · {doc.validityPeriod}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {doc.status === 'verified' ? (
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#34C759]/12 text-[#34C759]">
            <Check className="w-3 h-3 stroke-[3]" /> Verified
          </span>
        ) : doc.status === 'pending' ? (
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#FF9500]/12 text-[#FF9500]">
            <Clock className="w-3 h-3" /> Reviewing
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-red-50 text-red-600">
            Upload
          </span>
        )}
        <ChevronRight className="w-4 h-4 text-[#C7C7CC] dark:text-[#48484A]" />
      </div>
    </button>
  );
}
