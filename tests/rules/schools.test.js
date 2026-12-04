import { assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, Timestamp, serverTimestamp } from 'firebase/firestore';
import { getTestEnv, authedDb, unauthDb, seedDoc, schoolFactory, userFactory, studentFactory, SCHOOL_A_ID, SCHOOL_B_ID } from './helpers.js';

describe('Schools Collection Rules', () => {
  let env;

  beforeAll(async () => {
    env = await getTestEnv();
  });

  afterAll(async () => {
    if (env) await env.cleanup();
  });

  beforeEach(async () => {
    await env.clearFirestore();
    // Seed common schools
    await env.withSecurityRulesDisabled(async (context) => {
      const adminDb = context.firestore();
      await seedDoc(adminDb, 'schools', SCHOOL_A_ID, schoolFactory());
      await seedDoc(adminDb, 'schools', SCHOOL_B_ID, schoolFactory());
    });
  });

  describe('Read access', () => {
    it('allows super_admin to read any school', async () => {
      const superId = 'super-1';
      await env.withSecurityRulesDisabled(async (context) => {
        await seedDoc(context.firestore(), 'users', superId, userFactory('super_admin', null));
      });
      const db = authedDb(env, superId);
      await assertSucceeds(getDoc(doc(db, 'schools', SCHOOL_A_ID)));
      await assertSucceeds(getDoc(doc(db, 'schools', SCHOOL_B_ID)));
    });

    it('allows staff to read their own school', async () => {
      const staffId = 'staff-1';
      await env.withSecurityRulesDisabled(async (context) => {
        await seedDoc(context.firestore(), 'users', staffId, userFactory('class_teacher', SCHOOL_A_ID));
      });
      const db = authedDb(env, staffId);
      await assertSucceeds(getDoc(doc(db, 'schools', SCHOOL_A_ID)));
    });

    it('denies staff reading a different school', async () => {
      const staffId = 'staff-1';
      await env.withSecurityRulesDisabled(async (context) => {
        await seedDoc(context.firestore(), 'users', staffId, userFactory('class_teacher', SCHOOL_A_ID));
      });
      const db = authedDb(env, staffId);
      await assertFails(getDoc(doc(db, 'schools', SCHOOL_B_ID)));
    });

    it('denies unauthenticated reading schools', async () => {
      const db = unauthDb(env);
      await assertFails(getDoc(doc(db, 'schools', SCHOOL_A_ID)));
    });
  });

  describe('Create access', () => {
    it('allows only super_admin to create schools', async () => {
      const superId = 'super-1';
      await env.withSecurityRulesDisabled(async (context) => {
        await seedDoc(context.firestore(), 'users', superId, userFactory('super_admin', null));
      });
      const db = authedDb(env, superId);
      await assertSucceeds(setDoc(doc(db, 'schools', 'new-school'), schoolFactory()));
    });

    it('denies admin creating schools', async () => {
      const adminId = 'admin-1';
      await env.withSecurityRulesDisabled(async (context) => {
        await seedDoc(context.firestore(), 'users', adminId, userFactory('admin', SCHOOL_A_ID));
      });
      const db = authedDb(env, adminId);
      await assertFails(setDoc(doc(db, 'schools', 'new-school'), schoolFactory()));
    });
  });

  describe('Update access', () => {
    it('allows super_admin to update any school', async () => {
      const superId = 'super-1';
      await env.withSecurityRulesDisabled(async (context) => {
        await seedDoc(context.firestore(), 'users', superId, userFactory('super_admin', null));
      });
      const db = authedDb(env, superId);
      await assertSucceeds(updateDoc(doc(db, 'schools', SCHOOL_A_ID), { name: 'Updated Name' }));
    });

    it('allows admin to update their own school non-subscription fields', async () => {
      const adminId = 'admin-1';
      await env.withSecurityRulesDisabled(async (context) => {
        await seedDoc(context.firestore(), 'users', adminId, userFactory('admin', SCHOOL_A_ID));
      });
      const db = authedDb(env, adminId);
      await assertSucceeds(updateDoc(doc(db, 'schools', SCHOOL_A_ID), { name: 'Updated Name' }));
    });

    it('denies admin updating subscription fields', async () => {
      const adminId = 'admin-1';
      await env.withSecurityRulesDisabled(async (context) => {
        await seedDoc(context.firestore(), 'users', adminId, userFactory('admin', SCHOOL_A_ID));
      });
      const db = authedDb(env, adminId);
      await assertFails(updateDoc(doc(db, 'schools', SCHOOL_A_ID), { subscriptionStatus: 'revoked' }));
      await assertFails(updateDoc(doc(db, 'schools', SCHOOL_A_ID), { subscriptionPlan: 'premium' }));
    });

    it('reserves arrears controls for the audited server action', async () => {
      await env.withSecurityRulesDisabled(async context => {
        await seedDoc(context.firestore(), 'users', 'admin-1', userFactory('admin', SCHOOL_A_ID));
        await seedDoc(context.firestore(), 'users', 'super-1', userFactory('super_admin', null));
      });
      for (const uid of ['admin-1', 'super-1']) {
        const school = doc(authedDb(env, uid), 'schools', SCHOOL_A_ID);
        await assertFails(updateDoc(school, { canComputeOrGenerate: false }));
        await assertFails(updateDoc(school, { amountOwed: 1000 }));
      }
    });

    it('lets a school admin request or cancel a transfer but reserves approval and invited profiles for the server', async () => {
      const uid = 'admin-1';
      await env.withSecurityRulesDisabled(context => seedDoc(context.firestore(), 'users', uid, userFactory('admin', SCHOOL_A_ID)));
      const db = authedDb(env, uid);
      const school = doc(db, 'schools', SCHOOL_A_ID);
      const pendingTransfer = {
        newAdmin: { email: 'recipient@example.test', fullName: 'Recipient' },
        requestedBy: uid, requestedAt: serverTimestamp(), invitationId: 'original', status: 'pending',
      };
      await assertFails(updateDoc(school, { pendingTransfer: { ...pendingTransfer, status: 'approved' } }));
      await assertSucceeds(updateDoc(school, { pendingTransfer }));
      await assertFails(updateDoc(school, { pendingTransfer: { ...pendingTransfer, invitationId: 'replacement' } }));
      await assertFails(setDoc(doc(db, 'users', 'invite-reserved'), userFactory('admin', SCHOOL_A_ID)));
      await assertSucceeds(updateDoc(school, { pendingTransfer: null }));
    });

    it('denies class_teacher updating their school', async () => {
      const teacherId = 'teacher-1';
      await env.withSecurityRulesDisabled(async (context) => {
        await seedDoc(context.firestore(), 'users', teacherId, userFactory('class_teacher', SCHOOL_A_ID));
      });
      const db = authedDb(env, teacherId);
      await assertFails(updateDoc(doc(db, 'schools', SCHOOL_A_ID), { name: 'Updated Name' }));
    });
  });

  it('enforces contact and receipt roles independently', async () => {
    const roles = ['admin', 'principal', 'deputy_principal', 'registrar', 'class_teacher', 'academic_master', 'subject_teacher', 'bursar'];
    await env.withSecurityRulesDisabled(async ctx => {
      const db = ctx.firestore();
      for (const role of roles) await seedDoc(db, 'users', role, userFactory(role, SCHOOL_A_ID));
      for (const collection of ['parents', 'fee_payments']) await seedDoc(db, collection, 'record', { schoolId: SCHOOL_A_ID });
    });
    for (const role of roles) {
      const db = authedDb(env, role);
      const contact = getDoc(doc(db, 'parents', 'record'));
      await (roles.slice(0, 5).includes(role) ? assertSucceeds(contact) : assertFails(contact));
      const receipt = getDoc(doc(db, 'fee_payments', 'record'));
      await (['admin', 'bursar'].includes(role) ? assertSucceeds(receipt) : assertFails(receipt));
    }
  });

  it('restricts Starter modules, attendance assignments, private shares and suspended administration', async () => {
    const policy = async fields => env.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(), 'schools', SCHOOL_A_ID), fields));
    await env.withSecurityRulesDisabled(async ctx => {
      const db = ctx.firestore();
      await seedDoc(db, 'users', 'office', userFactory('admin', SCHOOL_A_ID));
      await seedDoc(db, 'users', 'homeroom', userFactory('class_teacher', SCHOOL_A_ID));
      await seedDoc(db, 'teachers', 'faculty', { schoolId: SCHOOL_A_ID, userId: 'homeroom', homeroom: 'G7|A' });
      await seedDoc(db, 'shared_timetables', 'schedule', { schoolId: SCHOOL_A_ID });
    });
    const admin = authedDb(env, 'office');
    const teacher = authedDb(env, 'homeroom');
    const day = { schoolId: SCHOOL_A_ID, grade: 'G7', stream: 'A', teacherId: 'faculty', date: '2026-12-04' };
    await assertSucceeds(setDoc(doc(teacher, 'attendance', SCHOOL_A_ID + '__G7__A__2026-12-04'), day));
    await assertFails(setDoc(doc(teacher, 'attendance', SCHOOL_A_ID + '__G7__B__2026-12-04'), { ...day, stream: 'B' }));
    await assertFails(getDoc(doc(unauthDb(env), 'shared_timetables', 'schedule')));
    await policy({ subscriptionPlan: 'starter' });
    await assertFails(setDoc(doc(admin, 'attendance', SCHOOL_A_ID + '__G7__A__2026-12-04'), day));
    await assertFails(setDoc(doc(admin, 'result_releases', 'release'), { schoolId: SCHOOL_A_ID }));
    await assertSucceeds(setDoc(doc(admin, 'students', 'learner'), studentFactory(SCHOOL_A_ID)));
    await policy({ status: 'suspended' });
    await assertSucceeds(getDoc(doc(admin, 'schools', SCHOOL_A_ID)));
    await assertFails(updateDoc(doc(admin, 'users', 'homeroom'), { fullName: 'Updated' }));
    await assertFails(updateDoc(doc(admin, 'schools', SCHOOL_A_ID), { schoolName: 'Updated' }));
  });

  describe('Subscription enforcement on operational collections', () => {
    const adminId = 'admin-1';

    beforeEach(async () => {
      await env.withSecurityRulesDisabled(async (context) => {
        await seedDoc(context.firestore(), 'users', adminId, userFactory('admin', SCHOOL_A_ID));
      });
    });

    it('allows admin to create student when subscription is active', async () => {
      const db = authedDb(env, adminId);
      await assertSucceeds(setDoc(doc(db, 'students', 'new-student'), studentFactory(SCHOOL_A_ID)));
    });

    it('blocks computed results and publications in arrears while preserving other school operations', async () => {
      const db = authedDb(env, adminId);
      const results = doc(db, 'results', 'result');
      const release = doc(db, 'result_releases', 'release');
      await assertSucceeds(setDoc(results, { schoolId: SCHOOL_A_ID, score: 60 }));
      await env.withSecurityRulesDisabled(context => updateDoc(doc(context.firestore(), 'schools', SCHOOL_A_ID), { canComputeOrGenerate: false }));
      await assertFails(updateDoc(results, { score: 65 }));
      await assertFails(setDoc(release, { schoolId: SCHOOL_A_ID, published: true }));
      await assertSucceeds(getDoc(results));
      await assertSucceeds(setDoc(doc(db, 'students', 'new-student'), studentFactory(SCHOOL_A_ID)));
    });

    it('denies admin creating student when subscriptionExpiresAt is in the past', async () => {
      await env.withSecurityRulesDisabled(async (context) => {
        await updateDoc(doc(context.firestore(), 'schools', SCHOOL_A_ID), {
          subscriptionExpiresAt: Timestamp.fromDate(new Date(Date.now() - 24 * 60 * 60 * 1000))
        });
      });
      const db = authedDb(env, adminId);
      await assertFails(setDoc(doc(db, 'students', 'new-student'), studentFactory(SCHOOL_A_ID)));
    });

    it('denies admin creating student when subscriptionStatus is expired', async () => {
      await env.withSecurityRulesDisabled(async (context) => {
        await updateDoc(doc(context.firestore(), 'schools', SCHOOL_A_ID), {
          subscriptionStatus: 'expired'
        });
      });
      const db = authedDb(env, adminId);
      await assertFails(setDoc(doc(db, 'students', 'new-student'), studentFactory(SCHOOL_A_ID)));
    });

    it('denies admin creating student when school status is suspended', async () => {
      await env.withSecurityRulesDisabled(async (context) => {
        await updateDoc(doc(context.firestore(), 'schools', SCHOOL_A_ID), {
          status: 'suspended'
        });
      });
      const db = authedDb(env, adminId);
      await assertFails(setDoc(doc(db, 'students', 'new-student'), studentFactory(SCHOOL_A_ID)));
    });
  });
});
