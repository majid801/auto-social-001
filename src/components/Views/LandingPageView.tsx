import React from 'react';
import {
  Instagram,
  Sparkles,
  Zap,
  Calendar,
  Film,
  CheckCircle2,
  ArrowRight,
  ShieldCheck,
  TrendingUp,
  Image as ImageIcon,
  Wand2,
  Lock,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';

export const LandingPageView: React.FC = () => {
  const { signInWithGoogle, loading } = useAuth();

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col selection:bg-purple-500 selection:text-white">
      {/* Navigation Bar */}
      <header className="sticky top-0 z-40 bg-white/85 dark:bg-slate-950/85 backdrop-blur-md border-b border-slate-200 dark:border-slate-800/80 px-4 sm:px-8 py-4">
        <div className="max-w-7xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-purple-600 via-pink-600 to-amber-500 flex items-center justify-center text-white shadow-md shadow-purple-500/20">
              <Instagram className="w-6 h-6" />
            </div>
            <div>
              <span className="font-extrabold text-slate-900 dark:text-white text-lg tracking-tight">AutoSocial AI</span>
              <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-500/20 text-purple-700 dark:text-purple-400 font-semibold border border-purple-200 dark:border-purple-500/30">
                Instagram Only
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={signInWithGoogle}
              disabled={loading}
              className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white font-semibold text-xs sm:text-sm shadow-lg shadow-purple-600/25 transition flex items-center gap-2 active:scale-95"
            >
              <span>Get Started with Google</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <main className="flex-1">
        <section className="relative overflow-hidden pt-16 pb-24 px-4 sm:px-8">
          <div className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[600px] h-[600px] bg-purple-500/10 rounded-full blur-[140px] pointer-events-none" />

          <div className="max-w-4xl mx-auto text-center relative z-10 space-y-6">
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-purple-100 dark:bg-purple-500/10 text-purple-700 dark:text-purple-400 border border-purple-200 dark:border-purple-500/20 text-xs font-semibold">
              <Sparkles className="w-3.5 h-3.5" />
              <span>Dedicated Instagram Content Automation Platform</span>
            </div>

            <h1 className="text-4xl sm:text-6xl font-extrabold text-slate-900 dark:text-white tracking-tight leading-[1.15]">
              Autonomous Instagram Growth & Publishing Powered by{' '}
              <span className="bg-gradient-to-r from-purple-600 via-pink-600 to-amber-500 bg-clip-text text-transparent">
                Open-Source Local AI & Publora
              </span>
            </h1>

            <p className="text-sm sm:text-lg text-slate-600 dark:text-slate-400 max-w-2xl mx-auto leading-relaxed">
              Plan scripts with local Ollama, generate visuals with ComfyUI CPU, render vertical MP4 Reels via Short Video Maker (FFmpeg), and schedule or publish to Instagram with zero paid AI keys.
            </p>

            <div className="pt-4 flex flex-col sm:flex-row items-center justify-center gap-4">
              <button
                onClick={signInWithGoogle}
                disabled={loading}
                className="w-full sm:w-auto px-8 py-4 rounded-2xl bg-gradient-to-r from-purple-600 via-pink-600 to-indigo-600 hover:from-purple-500 hover:via-pink-500 hover:to-indigo-500 text-white font-bold text-sm shadow-xl shadow-purple-600/25 transition flex items-center justify-center gap-2.5 active:scale-95"
              >
                <span>Launch AutoSocial AI</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>

            <div className="pt-6 flex flex-wrap items-center justify-center gap-6 text-xs text-slate-600 dark:text-slate-400">
              <span className="flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                Zero-password OAuth security
              </span>
              <span className="flex items-center gap-1.5">
                <Zap className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                Official Publora v1 REST API
              </span>
              <span className="flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-pink-600 dark:text-pink-400" />
                Ollama • ComfyUI CPU • FFmpeg Reels
              </span>
            </div>
          </div>
        </section>

        {/* 4-Step Workflow Section */}
        <section className="py-16 px-4 sm:px-8 border-t border-slate-200 dark:border-slate-900 bg-white dark:bg-slate-950/60">
          <div className="max-w-6xl mx-auto space-y-12">
            <div className="text-center space-y-2">
              <h2 className="text-xs font-bold text-purple-600 dark:text-purple-400 uppercase tracking-widest">
                The Complete Instagram Workflow
              </h2>
              <p className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white">
                From Raw Idea to Scheduled Instagram Reel in Minutes
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
              {[
                {
                  step: '01',
                  title: 'Connect Account',
                  desc: 'Link your Instagram profile via official Publora API with zero password sharing.',
                },
                {
                  step: '02',
                  title: 'Create Locally',
                  desc: 'Ollama drafts hooks, captions, hashtags & scripts while ComfyUI CPU & FFmpeg build images and MP4 reels.',
                },
                {
                  step: '03',
                  title: 'Visual Preview & Review',
                  desc: 'Preview inside an Instagram mockup, refine scenes, attach media, and approve for publishing.',
                },
                {
                  step: '04',
                  title: 'Automated Publishing',
                  desc: 'Server-side scheduler dispatches your approved posts with duplicate protection.',
                },
              ].map((item) => (
                <div
                  key={item.step}
                  className="p-6 rounded-2xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800/80 space-y-3"
                >
                  <span className="text-2xl font-black text-purple-600/70 dark:text-purple-500/60 font-mono">
                    {item.step}
                  </span>
                  <h3 className="font-bold text-slate-900 dark:text-white text-base">{item.title}</h3>
                  <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">{item.desc}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Core Capabilities Grid */}
        <section className="py-20 px-4 sm:px-8 border-t border-slate-200 dark:border-slate-900">
          <div className="max-w-6xl mx-auto space-y-12">
            <div className="text-center space-y-2">
              <h2 className="text-xs font-bold text-purple-600 dark:text-purple-400 uppercase tracking-widest">
                Built Exclusively for Instagram Creators
              </h2>
              <p className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white">
                Everything You Need to Dominate the Feed
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 shadow-xs">
                <div className="w-10 h-10 rounded-xl bg-purple-100 dark:bg-purple-500/10 text-purple-600 dark:text-purple-400 flex items-center justify-center">
                  <Film className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-slate-900 dark:text-white text-base">Short Video Maker Studio</h3>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Compose multi-scene 9:16 MP4 Reels locally with FFmpeg: images or scene plates, Ken Burns motion, burned-in captions, transitions & audio beds.
                </p>
              </div>

              <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 shadow-xs">
                <div className="w-10 h-10 rounded-xl bg-pink-100 dark:bg-pink-500/10 text-pink-600 dark:text-pink-400 flex items-center justify-center">
                  <ImageIcon className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-slate-900 dark:text-white text-base">ComfyUI CPU Image Studio</h3>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Generate and edit watermark-free 1:1 square, 4:5 portrait, and 9:16 story visuals using your local ComfyUI installation without a GPU.
                </p>
              </div>

              <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 shadow-xs">
                <div className="w-10 h-10 rounded-xl bg-indigo-100 dark:bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                  <Wand2 className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-slate-900 dark:text-white text-base">13 Local Agent Skills</h3>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Integrated ig-audit, ig-caption, ig-viral, ig-human, and ig-carousel workflows powered by lightweight 8 GB RAM Ollama models.
                </p>
              </div>

              <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 shadow-xs">
                <div className="w-10 h-10 rounded-xl bg-emerald-100 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                  <Calendar className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-slate-900 dark:text-white text-base">Content Calendar</h3>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Visualize your planned feed and reels schedule across Monthly, Weekly, and List views with drag-and-drop rescheduling.
                </p>
              </div>

              <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 shadow-xs">
                <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center">
                  <Zap className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-slate-900 dark:text-white text-base">24/7 Automation Centre</h3>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Scheduled background routines that curate daily ideas, plan weekly schedules, and dispatch approved posts cleanly.
                </p>
              </div>

              <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 shadow-xs">
                <div className="w-10 h-10 rounded-xl bg-blue-100 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-slate-900 dark:text-white text-base">Approved Publishing Protection</h3>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Unapproved content is never published. Strict approval gates and cryptographic idempotency headers protect against double-posting.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-slate-200 dark:border-slate-900 py-8 px-4 sm:px-8 text-center text-xs text-slate-500">
        <p>© 2026 AutoSocial AI. Dedicated Instagram Content Automation Platform.</p>
        <p className="mt-1">Powered by Local Ollama, ComfyUI CPU, FFmpeg Short Video Maker, Firebase, and Publora API.</p>
      </footer>
    </div>
  );
};
