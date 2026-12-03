import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../../hooks/useAuth';
import { LogOut, Menu, Trophy, UserRound, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';

export default function Navbar() {
  const [isOpen, setIsOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const mobileMenuButtonRef = useRef<HTMLButtonElement>(null);
  const location = useLocation();
  const { user, logout, isAdmin } = useAuth();

  useEffect(() => {
    if (!isOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setIsOpen(false);
      mobileMenuButtonRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [isOpen]);

  useEffect(() => {
    const handleScroll = () => setScrolled(window.scrollY > 50);
    handleScroll();
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  useEffect(() => {
    if (location.hash !== '#pricing') return;
    requestAnimationFrame(() => document.getElementById('pricing')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }, [location.hash, location.pathname]);

  useEffect(() => {
    setIsOpen(false);
  }, [location.pathname, location.hash]);

  const navLinks = [
    { label: 'Početna', path: '/' },
    { label: 'Naše performanse', path: '/stats' },
    { label: 'Fudbalska statistika', path: '/fudbal' },
    { label: 'Paketi', path: '/#pricing' },
    { label: 'Dnevni tipovi', path: '/daily-tips' },
    { label: 'Istorija', path: '/history' },
    { label: 'Kontakt', path: '/contact' },
  ];

  const accountLinks = user
    ? [
      { label: 'Dashboard', path: '/dashboard' },
      ...(isAdmin ? [{ label: 'Admin', path: '/admin' }] : []),
    ]
    : [];

  const isHome = location.pathname === '/';
  const compact = scrolled || !isHome;
  return (
    <nav className={`fixed left-0 top-0 z-50 w-full transition-all duration-300 ${
      compact || isOpen ? 'bg-neutral-950/95 backdrop-blur-xl shadow-[inset_0_-1px_0_rgba(255,255,255,0.05)]' : 'bg-transparent'
    }`}>
      <div className={`mx-auto flex max-w-7xl items-center justify-between gap-4 px-5 transition-[height] duration-300 md:px-6 ${compact ? 'h-16' : 'h-20'}`}>
        <Link to="/" className="flex shrink-0 items-center gap-2 whitespace-nowrap font-display text-2xl font-black tracking-tighter">
          <Trophy className="text-gold-500" size={28} />
          <span><span className="gold-text">ELITE</span> TIPS</span>
        </Link>

        <div className="hidden shrink-0 items-center gap-4 whitespace-nowrap xl:flex">
          {navLinks.map((link) => (
            link.path === '/fudbal' ? <a key={link.path} href={link.path} className="text-[12px] font-black uppercase tracking-widest text-neutral-400 transition-colors hover:text-gold-500">{link.label}</a> :
            <Link
              key={link.path}
              to={link.path}
              className={`text-[12px] font-black uppercase tracking-widest transition-colors hover:text-gold-500 ${
                location.pathname === link.path ? 'text-gold-500' : 'text-neutral-400'
              }`}
            >
              {link.label}
            </Link>
          ))}
        </div>

        <div className="hidden min-w-0 items-center gap-3 whitespace-nowrap xl:flex">
          {accountLinks.map((link) => (
            <Link
              key={link.path}
              to={link.path}
              className={`shrink-0 text-[11px] font-black uppercase tracking-widest transition-colors hover:text-gold-500 ${
                location.pathname === link.path ? 'text-gold-500' : 'text-neutral-500'
              }`}
            >
              {link.label}
            </Link>
          ))}
          {user ? (
            <>
              <span className="min-w-0 max-w-[180px] truncate text-xs font-bold text-neutral-500" title={user.email}>{user.email}</span>
              <button
                type="button"
                onClick={logout}
                className="shrink-0 rounded-xl bg-white/5 p-2 text-neutral-400 transition-all hover:bg-red-500/10 hover:text-red-400"
                aria-label="Odjavi se"
              >
                <LogOut size={19} />
              </button>
            </>
          ) : (
            <Link to="/login" className="inline-flex items-center gap-2 rounded-xl border border-gold-500/75 px-5 py-2.5 text-[12px] font-black uppercase tracking-widest text-neutral-200 transition-colors hover:bg-gold-500/10 hover:text-gold-300">
              <UserRound size={17} /> Prijava
            </Link>
          )}
        </div>

        <button
          ref={mobileMenuButtonRef}
          type="button"
          className="shrink-0 rounded-lg border border-white/10 bg-white/[0.035] p-2 text-neutral-100 transition-colors hover:border-gold-500/35 hover:text-gold-300 xl:hidden"
          onClick={() => setIsOpen((open) => !open)}
          aria-label={isOpen ? 'Zatvori meni' : 'Otvori meni'}
          aria-expanded={isOpen}
          aria-controls="mobile-primary-navigation"
        >
          {isOpen ? <X size={28} /> : <Menu size={28} />}
        </button>
      </div>

      <div id="mobile-primary-navigation" className="xl:hidden">
        <AnimatePresence>
          {isOpen && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className={`overflow-y-auto overscroll-contain border-b border-white/5 bg-neutral-950 ${compact ? 'max-h-[calc(100dvh-4rem)]' : 'max-h-[calc(100dvh-5rem)]'}`}
            >
              <div className="flex flex-col gap-3 px-6 py-7">
                {[...navLinks, ...accountLinks].map((link) => (
                  link.path === '/fudbal' ? <a key={link.path} href={link.path} onClick={() => setIsOpen(false)} className="rounded-2xl px-4 py-3 text-sm font-black uppercase tracking-widest text-neutral-400">{link.label}</a> :
                  <Link
                    key={link.path}
                    to={link.path}
                    onClick={() => setIsOpen(false)}
                    className={`rounded-2xl px-4 py-3 text-sm font-black uppercase tracking-widest ${
                      location.pathname === link.path ? 'bg-gold-500/10 text-gold-500' : 'text-neutral-400'
                    }`}
                  >
                    {link.label}
                  </Link>
                ))}
                <div className="my-2 h-px bg-white/5" />
                {user ? (
                  <div className="flex flex-col gap-4">
                    <div className="min-w-0 max-w-full text-xs font-bold text-neutral-500 [overflow-wrap:anywhere] [word-break:normal]">{user.email}</div>
                    <button
                      onClick={() => { logout(); setIsOpen(false); }}
                      className="flex items-center gap-2 font-bold text-red-400"
                    >
                      <LogOut size={20} /> Odjavi se
                    </button>
                  </div>
                ) : (
                  <Link to="/login" onClick={() => setIsOpen(false)} className="rounded-2xl border border-white/10 py-4 text-center font-bold">
                    Prijava
                  </Link>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </nav>
  );
}
