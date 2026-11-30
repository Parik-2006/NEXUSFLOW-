/**
 * server/routes/ai.js
 * NEXUSFLOW 3.0 — AI quiz generation + submission ($0 OmniRoute only).
 *
 * FIX 5 (Combined Fixes 1–5):
 *  - Each quiz contains EXACTLY 5 MCQ questions.
 *  - Each question has EXACTLY 4 options, exactly 1 correct answer,
 *    and an explanation.
 *  - AI generation is OPTIONAL and validates its output before trusting it.
 *  - On any AI failure (or invalid output) we fall back to a deterministic
 *    5-question bank per skill — never blocks the user.
 *  - Verification threshold is 3 / 5 correct (NOT 80% of score).
 */
import { Router } from "express";
import mongoose from "mongoose";
import { requireAuth } from "../auth.js";
import { resolveAuthUser } from "./teams.js";
import User from "../models/User.js";
import {
  resolveCanonicalSkillId,
  SKILL_QUESTION_POOLS,
} from "../constants/quizQuestionBanks.js";

import { bankForSkill, tryGenerateAI } from "../services/skillQuizService.js"; // Phase 5.1: quiz bank + generation

const router = Router();


router.post("/ai/quiz/generate", requireAuth, async (req, res) => {
  try {
    const { skill, difficulty = "intermediate" } = req.body ?? {};
    if (!skill || !String(skill).trim()) {
      return res.status(400).json({ error: "Skill is required." });
    }
    const skillKey = String(skill).trim();
    const canonicalId = resolveCanonicalSkillId(skillKey);

    // 1. Try AI with strict skill prompt
    const ai = await tryGenerateAI(skillKey, difficulty);
    if (ai) {
      const quiz = {
        skill: skillKey,
        canonicalId,
        difficulty,
        questionCount: 5,
        questions: ai.questions.map((q, i) => ({
          index: i,
          question: q.question,
          options: q.options,
          correctIndex: q.correctIndex,
          explanation: q.explanation || "Correct answer.",
        })),
        source: "ai",
      };
      return res.json({ success: true, quiz });
    }

    // 2. Deterministic skill-specific fallback (drawn from canonical 15+ pool)
    const bank = bankForSkill(skillKey);
    // Shuffle and pick 5 distinct questions
    const shuffled = [...bank].sort(() => Math.random() - 0.5);
    const selected = [];
    const seenQuestions = new Set();
    for (const q of shuffled) {
      if (!seenQuestions.has(q.question)) {
        seenQuestions.add(q.question);
        selected.push(q);
        if (selected.length === 5) break;
      }
    }
    const finalQuestions = selected.length === 5 ? selected : bank.slice(0, 5);

    const quiz = {
      skill: skillKey,
      canonicalId,
      difficulty,
      questionCount: 5,
      questions: finalQuestions.map((q, i) => ({
        index: i,
        question: q.question,
        options: q.options,
        correctIndex: q.correctIndex,
        explanation: q.explanation || "",
      })),
      source: "fallback",
    };
    res.json({ success: true, quiz });
  } catch (e) {
    res.status(500).json({ error: "We couldn't generate your quiz right now. Please try again." });
  }
});

// ── POST /api/ai/quiz/submit ──────────────────────────────────────────────────
// Verification threshold = 3 / 5 (NOT 80%).
router.post("/ai/quiz/submit", requireAuth, async (req, res) => {
  try {
    const authUser = await resolveAuthUser(req.user);
    if (!authUser) return res.status(401).json({ error: "Unauthorized" });

    const { skill, answers, difficulty, questions } = req.body ?? {};
    if (!skill || !Array.isArray(answers)) {
      return res.status(400).json({ error: "Skill and answers array are required." });
    }
    if (answers.length !== 5) {
      return res.status(400).json({ error: "Quiz must have exactly 5 answers." });
    }
    const skillKey = String(skill).trim();
    const bank = bankForSkill(skillKey);

    // Scoring: prefer questions array if provided, otherwise fallback to static bank.
    let correct = 0;
    const detail = [];
    for (let i = 0; i < 5; i++) {
      const a = answers[i];
      const q = questions && questions[i];
      const expected = typeof q?.correctIndex === "number" ? q.correctIndex : (bank[i]?.correctIndex ?? -1);
      const ok = typeof a === "number" && a === expected;
      if (ok) correct++;
      detail.push({
        questionIndex: i,
        questionText: q?.question || bank[i]?.question || "",
        userAnswer: a,
        correctIndex: expected,
        correct: ok,
        explanation: q?.explanation || bank[i]?.explanation || "",
      });
    }
    const verified = correct >= 3;

    // FIX 1 Sync: When quiz passes, add skill to user's profile
    if (verified && authUser?._id) {
      await User.updateOne(
        { _id: authUser._id },
        { $addToSet: { skills: skillKey } }
      ).catch(() => {});
    }

    res.json({
      success: true,
      result: {
        skill: skillKey,
        score: correct,
        total: 5,
        percentage: Math.round((correct / 5) * 100), // additive (Phase 2)
        verified,
        threshold: 3,
        difficulty: difficulty || "intermediate",
        detail,
      },
    });
  } catch (e) {
    res.status(500).json({ error: "We couldn't score your quiz right now. Please try again." });
  }
});

export default router;