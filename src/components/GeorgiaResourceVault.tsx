import React, { useState } from 'react';
import { 
  Landmark, 
  MapPin, 
  Phone, 
  Search, 
  Filter, 
  ExternalLink, 
  ShieldCheck, 
  Award,
  Compass
} from 'lucide-react';
import { GEORGIA_CORRIDOR_RESOURCES } from '../data/georgiaResources';
import { GeorgiaResourceItem } from '../types';

// Build a tap-to-call href from a display phone number, e.g. "(404) 555-1234" -> "tel:+14045551234"
const telHref = (contact: string) => {
  const digits = contact.replace(/\D/g, '');
  const national = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  return `tel:+1${national}`;
};

interface GeorgiaResourceVaultProps {
  /** Category to open on. The entry screen's opening question routes to
   *  the tapped need's Vault category; every other path uses 'All'. */
  initialCategory?: string;
}

export const GeorgiaResourceVault: React.FC<GeorgiaResourceVaultProps> = ({ initialCategory = 'All' }) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>(initialCategory);
  const [selectedCorridor, setSelectedCorridor] = useState<string>('All');

  const categories = [
    'All',
    'Vital Records & DDS',
    'Transit & Mobility',
    'Housing & Support',
    'Second Chance Banking',
    'Apprenticeships & Trades',
    'Legal Aid',
    'Employment & Job Placement',
    'Healthcare',
    'Food Assistance'
  ];

  // Short labels for the tab buttons (full category names stay on the cards)
  const categoryLabels: Record<string, string> = {
    'All': 'All',
    'Vital Records & DDS': 'Vital Records',
    'Transit & Mobility': 'Transit',
    'Housing & Support': 'Housing',
    'Second Chance Banking': 'Banking',
    'Apprenticeships & Trades': 'Trades',
    'Legal Aid': 'Legal Aid',
    'Employment & Job Placement': 'Employment',
    'Healthcare': 'Healthcare',
    'Food Assistance': 'Food'
  };

  const categoryCount = (c: string) =>
    c === 'All'
      ? GEORGIA_CORRIDOR_RESOURCES.length
      : GEORGIA_CORRIDOR_RESOURCES.filter((r) => r.category === c).length;

  const corridors = ['All', 'Atlanta Metro', 'Macon / Central GA', 'Statewide GA'];

  const filteredResources = GEORGIA_CORRIDOR_RESOURCES.filter((item: GeorgiaResourceItem) => {
    const matchesCat = selectedCategory === 'All' || item.category === selectedCategory;
    const matchesCorridor = selectedCorridor === 'All' || item.corridor === selectedCorridor;
    const matchesSearch = 
      item.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      item.notes.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (item.address && item.address.toLowerCase().includes(searchQuery.toLowerCase()));
    return matchesCat && matchesCorridor && matchesSearch;
  });

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {/* Vault Header */}
      <div className="bg-stone-900/80 border border-stone-800 rounded-xl p-5 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded text-xs font-mono font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
                RESOURCE DIRECTORY
              </span>
              <h2 className="text-lg font-bold text-stone-100">
                Georgia Resource Vault
              </h2>
            </div>
            <p className="text-xs sm:text-sm text-stone-400 max-w-3xl">
              Street addresses, phone numbers, and websites for places that help with IDs and records, rides, housing, banking, job training, legal aid, jobs, health care, and food — in Atlanta, Macon, and across Georgia. Each listing is checked before it goes in.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono text-stone-400 bg-stone-950 px-3 py-1.5 rounded-lg border border-stone-800">
              {filteredResources.length} Verified Agencies
            </span>
          </div>
        </div>
      </div>

      {/* Filters & Search */}
      <div className="bg-stone-900/60 p-4 rounded-xl border border-stone-800 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
        <div className="md:col-span-8 relative">
          <Search className="w-4 h-4 text-stone-400 absolute left-3.5 top-3.5" />
          <input
            id="resource-search-input"
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by agency, street, certification, or service..."
            className="w-full bg-stone-950 border border-stone-700/80 rounded-lg pl-10 pr-4 py-2.5 text-xs sm:text-sm text-stone-100 placeholder-stone-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
          />
        </div>

        <div className="md:col-span-4">
          <select
            id="resource-corridor-select"
            value={selectedCorridor}
            onChange={(e) => setSelectedCorridor(e.target.value)}
            className="w-full bg-stone-950 border border-stone-700/80 rounded-lg px-3 py-2.5 text-xs text-stone-200 focus:outline-none focus:ring-1 focus:ring-amber-500"
          >
            {corridors.map((c) => (
              <option key={c} value={c}>
                Corridor: {c}
              </option>
            ))}
          </select>
        </div>
        </div>

        {/* Category Tabs */}
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Resource categories">
          {categories.map((c) => {
            const isActive = selectedCategory === c;
            return (
              <button
                key={c}
                role="tab"
                aria-selected={isActive}
                onClick={() => setSelectedCategory(c)}
                className={
                  isActive
                    ? 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-500/20 text-amber-200 border border-amber-500/50 focus:outline-none focus:ring-1 focus:ring-amber-500'
                    : 'px-3 py-1.5 rounded-lg text-xs font-medium bg-stone-950 text-stone-300 border border-stone-700/80 hover:border-amber-500/40 hover:text-amber-200 focus:outline-none focus:ring-1 focus:ring-amber-500'
                }
              >
                {categoryLabels[c]}{' '}
                <span className={isActive ? 'text-amber-300/80' : 'text-stone-500'}>
                  ({categoryCount(c)})
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Grid of Resources */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {filteredResources.map((item, idx) => (
          <div
            key={idx}
            className="p-4 rounded-xl bg-stone-900 border border-stone-800 hover:border-amber-500/40 transition-all flex flex-col justify-between space-y-3 group"
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                  {item.category}
                </span>
                {item.badge && (
                  <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-stone-800 text-stone-300 border border-stone-700">
                    {item.badge}
                  </span>
                )}
              </div>

              <h3 className="text-sm font-bold text-stone-100 group-hover:text-amber-200 transition-colors font-sans">
                {item.name}
              </h3>

              <p className="text-xs text-stone-300 leading-relaxed">
                {item.notes}
              </p>
            </div>

            <div className="pt-3 border-t border-stone-800 space-y-1.5 text-xs font-mono text-stone-400">
              {item.address && (
                <div className="flex items-start gap-1.5 text-[11px]">
                  <MapPin className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  <span className="text-stone-300">{item.address}</span>
                </div>
              )}
              {item.contact && (
                <div className="flex items-center gap-1.5 text-[11px]">
                  <Phone className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <a
                    href={telHref(item.contact)}
                    className="text-stone-300 hover:text-amber-200 underline-offset-2 hover:underline"
                    aria-label={`Call ${item.name} at ${item.contact}`}
                  >
                    {item.contact}
                  </a>
                </div>
              )}
              {item.directUrl && (
                <div className="flex items-center gap-1.5 text-[11px]">
                  <ExternalLink className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  <a
                    href={item.directUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-stone-300 hover:text-amber-200 underline decoration-stone-600 hover:decoration-amber-400 underline-offset-2 break-all"
                  >
                    {item.directUrl.replace(/^https?:\/\//, '')}
                  </a>
                </div>
              )}
              <div className="flex items-center justify-between pt-1 text-[10px] text-stone-500">
                <span>Corridor: {item.corridor}</span>
                <span className="text-emerald-400 font-semibold">Verified Agency</span>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
