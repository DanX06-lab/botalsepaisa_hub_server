const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();

// Admin authentication middleware
const adminAuth = (req, res, next) => {
  const token = req.headers.authorization?.replace('Bearer ', '');
  
  if (!token) {
    return res.status(401).json({ success: false, message: 'Admin token required' });
  }
  
  // Simple admin verification
  if (token === 'admin123' || token === process.env.ADMIN_TOKEN) {
    req.admin = { id: 'admin', role: 'admin' };
    next();
  } else {
    return res.status(403).json({ success: false, message: 'Invalid admin token' });
  }
};

// Schemas
const bottleSchema = new mongoose.Schema({
    qrCode: { type: String, required: true, unique: true },
    userId: { type: String, required: true },
    status: { 
        type: String, 
        enum: ['pending', 'completed', 'rejected'], 
        default: 'pending' 
    },
    reward: { type: Number, default: 1.00 },
    scannedAt: { type: Date, default: Date.now },
    approvedBy: String,
    approvedAt: Date,
    rejectedAt: Date,
    rejectionReason: String
});

const userSchema = new mongoose.Schema({
    userId: { type: String, required: true, unique: true },
    name: String,
    email: String,
    phone: String,
    wallet: { type: Number, default: 0 },
    totalBottles: { type: Number, default: 0 },
    createdAt: { type: Date, default: Date.now }
});

const adminActivitySchema = new mongoose.Schema({
    adminId: { type: String, required: true },
    action: { type: String, required: true },
    qrCode: { type: String, required: true },
    userId: String,
    reward: Number,
    reason: String,
    timestamp: { type: Date, default: Date.now }
});

// Models
const Bottle = mongoose.model('Bottle', bottleSchema);
const User = mongoose.model('User', userSchema);
const AdminActivity = mongoose.model('AdminActivity', adminActivitySchema);

// Helper function to extract reward from QR code
function getRewardFromQR(qrCode) {
    if (qrCode.includes('_S_')) return 0.50;  // 250ml
    if (qrCode.includes('_M_')) return 1.00;  // 500ml  
    if (qrCode.includes('_L_')) return 1.00;  // 1L
    if (qrCode.includes('_XL_')) return 2.00; // 2L
    return null; // Invalid QR
}

// =============================================
// PUBLIC ENDPOINTS (No Auth Required)
// =============================================

// 📊 DASHBOARD STATS
router.get('/dashboard-stats', async (req, res) => {
    try {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        
        const tomorrow = new Date(today);
        tomorrow.setDate(today.getDate() + 1);

        const [
            approvedToday,
            pendingRequests,
            totalUsers,
            totalBottlesProcessed,
            totalRevenueToday,
            recentActivity
        ] = await Promise.all([
            Bottle.countDocuments({ 
                status: 'completed',
                approvedAt: { $gte: today, $lt: tomorrow }
            }),
            Bottle.countDocuments({ status: 'pending' }),
            User.countDocuments({}),
            Bottle.countDocuments({ status: 'completed' }),
            Bottle.aggregate([
                {
                    $match: {
                        status: 'completed',
                        approvedAt: { $gte: today, $lt: tomorrow }
                    }
                },
                {
                    $group: {
                        _id: null,
                        total: { $sum: '$reward' }
                    }
                }
            ]).then(result => result[0]?.total || 0),
            AdminActivity.find()
                .sort({ timestamp: -1 })
                .limit(5)
        ]);

        const formattedActivity = recentActivity.map(activity => {
            const time = activity.timestamp.toLocaleTimeString('en-IN', { 
                hour: '2-digit', 
                minute: '2-digit' 
            });
            
            let text = '';
            if (activity.action === 'approved') {
                const rewardText = activity.reward === 0.5 ? '50p' : `₹${activity.reward}`;
                text = `Approved bottle ${activity.qrCode.substring(0, 8)}... (+${rewardText})`;
            } else if (activity.action === 'rejected') {
                text = `Rejected bottle ${activity.qrCode.substring(0, 8)}...`;
            }
            
            return { time, text, type: activity.action, adminId: activity.adminId };
        });

        const dashboardData = {
            approvedToday,
            pendingRequests,
            totalUsers,
            totalBottlesProcessed,
            totalRevenueToday,
            recentActivity: formattedActivity,
            lastUpdated: new Date().toLocaleTimeString('en-IN', { 
                hour: '2-digit', 
                minute: '2-digit',
                second: '2-digit'
            })
        };

        res.json({ success: true, data: dashboardData });

    } catch (error) {
        console.error('❌ Dashboard stats error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// 📊 HEALTH CHECK
router.get('/health', async (req, res) => {
    try {
        const dbStatus = mongoose.connection.readyState === 1 ? 'connected' : 'disconnected';
        const bottleCount = await Bottle.countDocuments({});
        
        res.json({
            success: true,
            server: 'Botalsepaisa Admin API',
            database: dbStatus,
            totalBottles: bottleCount,
            timestamp: new Date().toISOString()
        });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// =============================================
// NEW WORKFLOW ENDPOINTS
// =============================================

// 👤 USER SCAN ENDPOINT - Creates pending request (one-time only)
router.post('/user-scan', async (req, res) => {
    const { qrCode, userId } = req.body;

    try {
        console.log(`👤 User scan attempt: ${qrCode} by ${userId}`);

        // Check if QR already exists in database
        const existingBottle = await Bottle.findOne({ qrCode });
        
        if (existingBottle) {
            let message = '';
            let status = '';
            
            if (existingBottle.status === 'completed') {
                const rewardText = existingBottle.reward === 0.5 ? '50 paisa' : `₹${existingBottle.reward}`;
                message = `❌ This bottle has already been verified and rewarded ${rewardText}!`;
                status = 'already_completed';
            } else if (existingBottle.status === 'rejected') {
                message = '❌ This bottle was previously rejected by admin.';
                status = 'already_rejected';
            } else if (existingBottle.status === 'pending') {
                message = '❌ This QR has already been scanned and is waiting for admin verification.';
                status = 'already_pending';
            }
            
            return res.status(400).json({
                success: false,
                message,
                status,
                bottle: existingBottle
            });
        }

        // Extract reward from QR code pattern
        const reward = getRewardFromQR(qrCode);
        if (reward === null) {
            return res.status(400).json({
                success: false,
                message: '❌ Invalid QR code format. Please use a valid BotalSePaisa QR code.',
                status: 'invalid_qr'
            });
        }

        // Create new pending bottle request
        const bottle = new Bottle({
            qrCode,
            userId,
            status: 'pending',
            reward: reward,
            scannedAt: new Date()
        });

        await bottle.save();

        // Log user scan activity
        await AdminActivity.create({
            adminId: 'system',
            action: 'user_scanned',
            qrCode: bottle.qrCode,
            userId: bottle.userId,
            reward: reward
        });

        const rewardText = reward === 0.5 ? '50 paisa' : `₹${reward}`;

        console.log(`✅ Pending bottle created: ${qrCode} | User: ${userId} | Reward: ${rewardText}`);

        res.json({
            success: true,
            message: `✅ Bottle scanned! Waiting for admin verification. You'll get ${rewardText} once approved.`,
            bottle: {
                qrCode: bottle.qrCode,
                status: 'pending',
                reward: bottle.reward,
                rewardText: rewardText,
                scannedAt: bottle.scannedAt
            }
        });

    } catch (error) {
        console.error('User scan error:', error);
        if (error.code === 11000) {
            res.status(400).json({ 
                success: false, 
                message: '❌ This QR code has already been scanned.',
                status: 'duplicate_qr'
            });
        } else {
            res.status(500).json({ success: false, error: error.message });
        }
    }
});

// 🔍 CHECK QR STATUS - For admin scanner
router.post('/check-qr-status', adminAuth, async (req, res) => {
    const { qrCode } = req.body;

    try {
        const bottle = await Bottle.findOne({ qrCode });
        
        if (!bottle) {
            return res.status(404).json({
                success: false,
                message: 'QR code not found. User must scan it first.',
                status: 'not_found'
            });
        }

        const user = await User.findOne({ userId: bottle.userId });

        res.json({
            success: true,
            bottle: {
                qrCode: bottle.qrCode,
                userId: bottle.userId,
                userName: user?.name || 'Unknown User',
                status: bottle.status,
                reward: bottle.reward,
                rewardText: bottle.reward === 0.5 ? '50 paisa' : `₹${bottle.reward}`,
                scannedAt: bottle.scannedAt,
                approvedAt: bottle.approvedAt,
                rejectedAt: bottle.rejectedAt,
                rejectionReason: bottle.rejectionReason
            }
        });

    } catch (error) {
        console.error('QR status check error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// =============================================
// AUTHENTICATED ENDPOINTS (Require Admin Token)
// =============================================

// 📈 ADMIN STATS
router.get('/stats', adminAuth, async (req, res) => {
    try {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        
        const tomorrow = new Date(today);
        tomorrow.setDate(today.getDate() + 1);

        const [
            pending,
            completed,
            rejected,
            verifiedToday,
            totalUsers,
            totalReward
        ] = await Promise.all([
            Bottle.countDocuments({ status: 'pending' }),
            Bottle.countDocuments({ status: 'completed' }),
            Bottle.countDocuments({ status: 'rejected' }),
            Bottle.countDocuments({
                status: 'completed',
                approvedAt: { $gte: today, $lt: tomorrow }
            }),
            User.countDocuments({}),
            Bottle.aggregate([
                { $match: { status: 'completed' } },
                { $group: { _id: null, total: { $sum: '$reward' } } }
            ])
        ]);

        const stats = {
            pending,
            completed,
            rejected,
            verifiedToday,
            totalUsers,
            totalReward: totalReward[0]?.total || 0,
            conversionRate: pending > 0 ? ((completed / (completed + rejected)) * 100).toFixed(1) : 0
        };

        res.json({ success: true, stats });

    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// 🧴 VERIFY BOTTLE - Legacy endpoint (keeping for compatibility)
router.post('/verify-bottle', adminAuth, async (req, res) => {
    const { qrCode, userId } = req.body;

    try {
        const existingBottle = await Bottle.findOne({ qrCode });
        if (existingBottle) {
            return res.status(400).json({
                success: false,
                message: `This bottle has already been scanned. Status: ${existingBottle.status}`,
                status: existingBottle.status
            });
        }

        const reward = getRewardFromQR(qrCode) || 1.00;

        const bottle = new Bottle({
            qrCode,
            userId,
            status: 'pending',
            reward: reward
        });

        await bottle.save();

        // Log activity
        await AdminActivity.create({
            adminId: req.admin.id,
            action: 'verified',
            qrCode: bottle.qrCode,
            userId: bottle.userId,
            reward: reward
        });

        if (req.io) {
            req.io.to('admin-room').emit('new-bottle-scan', {
                qrCode: bottle.qrCode,
                userId: bottle.userId,
                scannedAt: bottle.scannedAt
            });
        }

        res.json({
            success: true,
            message: 'Bottle scanned successfully! Waiting for admin verification.',
            bottle: {
                qrCode: bottle.qrCode,
                status: bottle.status,
                reward: bottle.reward,
                scannedAt: bottle.scannedAt
            }
        });

    } catch (error) {
        console.error('Verify bottle error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ✅ APPROVE BOTTLE
router.post('/approve-bottle', adminAuth, async (req, res) => {
    const { qrCode, adminId = req.admin.id } = req.body;

    try {
        const bottle = await Bottle.findOneAndUpdate(
            { qrCode: qrCode, status: 'pending' },
            { 
                status: 'completed',
                approvedBy: adminId,
                approvedAt: new Date()
            },
            { new: true }
        );

        if (!bottle) {
            return res.status(404).json({ 
                success: false, 
                message: 'Bottle not found or already processed' 
            });
        }

        // Credit user wallet
        const user = await User.findOneAndUpdate(
            { userId: bottle.userId },
            { 
                $inc: { 
                    wallet: bottle.reward,
                    totalBottles: 1 
                } 
            },
            { upsert: true, new: true }
        );

        // Log admin activity
        await AdminActivity.create({
            adminId,
            action: 'approved',
            qrCode: bottle.qrCode,
            userId: bottle.userId,
            reward: bottle.reward
        });

        // Real-time notification
        if (req.io) {
            req.io.to('admin-room').emit('bottle-approved', {
                qrCode: bottle.qrCode,
                userId: bottle.userId,
                reward: bottle.reward,
                timestamp: bottle.approvedAt,
                userWallet: user.wallet
            });
        }

        const rewardText = bottle.reward === 0.5 ? '50 paisa' : `₹${bottle.reward}`;

        console.log(`✅ Bottle approved: ${qrCode} | User: ${bottle.userId} | Reward: ${rewardText}`);

        res.json({
            success: true,
            message: 'Bottle approved and user credited',
            bottle: {
                qrCode: bottle.qrCode,
                userId: bottle.userId,
                reward: bottle.reward,
                rewardText: rewardText,
                approvedAt: bottle.approvedAt
            },
            user: {
                userId: user.userId,
                wallet: user.wallet,
                totalBottles: user.totalBottles
            }
        });

    } catch (error) {
        console.error('Approval error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ❌ REJECT BOTTLE
router.post('/reject-bottle', adminAuth, async (req, res) => {
    const { qrCode, adminId = req.admin.id, reason = 'Physical bottle not received' } = req.body;

    try {
        const bottle = await Bottle.findOneAndUpdate(
            { qrCode: qrCode, status: 'pending' },
            { 
                status: 'rejected',
                approvedBy: adminId,
                rejectedAt: new Date(),
                rejectionReason: reason
            },
            { new: true }
        );

        if (!bottle) {
            return res.status(404).json({ 
                success: false, 
                message: 'Bottle not found or already processed' 
            });
        }

        // Log admin activity
        await AdminActivity.create({
            adminId,
            action: 'rejected',
            qrCode: bottle.qrCode,
            userId: bottle.userId,
            reward: 0,
            reason: reason
        });

        // Real-time notification
        if (req.io) {
            req.io.to('admin-room').emit('bottle-rejected', {
                qrCode: bottle.qrCode,
                userId: bottle.userId,
                reason: reason,
                timestamp: bottle.rejectedAt
            });
        }

        console.log(`❌ Bottle rejected: ${qrCode} | User: ${bottle.userId} | Reason: ${reason}`);

        res.json({
            success: true,
            message: 'Bottle request rejected',
            bottle: {
                qrCode: bottle.qrCode,
                userId: bottle.userId,
                rejectedAt: bottle.rejectedAt,
                reason: reason
            }
        });

    } catch (error) {
        console.error('Rejection error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// 📋 GET PENDING REQUESTS
router.get('/pending-requests', adminAuth, async (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 20;
        
        const pendingBottles = await Bottle.find({ status: 'pending' })
            .sort({ scannedAt: -1 })
            .limit(limit)
            .select('qrCode userId scannedAt reward');

        res.json({
            success: true,
            pending: pendingBottles,
            count: pendingBottles.length
        });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// 📋 GET RECENT VERIFICATIONS
router.get('/recent-verifications', adminAuth, async (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 20;
        
        const recentBottles = await Bottle.find()
            .sort({ scannedAt: -1 })
            .limit(limit)
            .select('qrCode userId status reward approvedAt rejectedAt scannedAt approvedBy rejectionReason');

        res.json({
            success: true,
            verifications: recentBottles
        });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// =============================================
// HISTORY & ANALYTICS ENDPOINTS
// =============================================

// 📋 GET BOTTLE FULL HISTORY - Complete lifecycle
router.get('/bottle-history/:qrCode', adminAuth, async (req, res) => {
    try {
        const { qrCode } = req.params;

        const bottle = await Bottle.findOne({ qrCode });
        if (!bottle) {
            return res.status(404).json({
                success: false,
                message: 'Bottle not found'
            });
        }

        const activities = await AdminActivity.find({ qrCode })
            .sort({ timestamp: 1 });

        const user = await User.findOne({ userId: bottle.userId });

        const timeline = [];
        
        // Initial scan
        timeline.push({
            step: 1,
            action: 'scanned',
            timestamp: bottle.scannedAt,
            description: 'Bottle QR code scanned by user',
            status: 'completed',
            details: {
                userId: bottle.userId,
                userName: user?.name || 'Unknown User',
                reward: bottle.reward
            }
        });

        // Admin activities
        activities.forEach((activity, index) => {
            timeline.push({
                step: index + 2,
                action: activity.action,
                timestamp: activity.timestamp,
                description: `Bottle ${activity.action} by admin`,
                status: 'completed',
                details: {
                    adminId: activity.adminId,
                    reward: activity.reward,
                    reason: activity.reason || null
                }
            });
        });

        // Current status
        timeline.push({
            step: timeline.length + 1,
            action: 'current_status',
            timestamp: new Date(),
            description: `Current status: ${bottle.status}`,
            status: bottle.status,
            details: {
                finalReward: bottle.status === 'completed' ? bottle.reward : 0,
                userWallet: user?.wallet || 0,
                userTotalBottles: user?.totalBottles || 0
            }
        });

        const historyData = {
            bottle: {
                qrCode: bottle.qrCode,
                userId: bottle.userId,
                currentStatus: bottle.status,
                totalReward: bottle.status === 'completed' ? bottle.reward : 0,
                scannedAt: bottle.scannedAt,
                completedAt: bottle.approvedAt || bottle.rejectedAt,
                processingTime: bottle.approvedAt || bottle.rejectedAt ? 
                    Math.round((new Date(bottle.approvedAt || bottle.rejectedAt) - new Date(bottle.scannedAt)) / 1000 / 60) : null
            },
            user: {
                userId: bottle.userId,
                name: user?.name || 'Unknown',
                email: user?.email || null,
                currentWallet: user?.wallet || 0,
                totalBottles: user?.totalBottles || 0
            },
            timeline: timeline,
            summary: {
                totalSteps: timeline.length,
                processingTimeMinutes: timeline[timeline.length - 1].timestamp && timeline[0].timestamp ? 
                    Math.round((new Date(timeline[timeline.length - 1].timestamp) - new Date(timeline[0].timestamp)) / 1000 / 60) : null,
                adminActions: activities.length,
                finalOutcome: bottle.status
            }
        };

        res.json({
            success: true,
            history: historyData
        });

    } catch (error) {
        console.error('Bottle history error:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

// 📋 GET ALL BOTTLES HISTORY - Paginated
router.get('/all-bottles-history', adminAuth, async (req, res) => {
    try {
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 50;
        const status = req.query.status;
        const userId = req.query.userId;
        const skip = (page - 1) * limit;

        let query = {};
        if (status) query.status = status;
        if (userId) query.userId = userId;

        const bottles = await Bottle.find(query)
            .sort({ scannedAt: -1 })
            .skip(skip)
            .limit(limit);

        const totalBottles = await Bottle.countDocuments(query);

        const bottleHistories = await Promise.all(
            bottles.map(async (bottle) => {
                const activities = await AdminActivity.find({ qrCode: bottle.qrCode })
                    .sort({ timestamp: -1 })
                    .limit(5);

                return {
                    qrCode: bottle.qrCode,
                    userId: bottle.userId,
                    status: bottle.status,
                    reward: bottle.reward,
                    scannedAt: bottle.scannedAt,
                    approvedAt: bottle.approvedAt,
                    rejectedAt: bottle.rejectedAt,
                    approvedBy: bottle.approvedBy,
                    rejectionReason: bottle.rejectionReason,
                    processingTimeMinutes: bottle.approvedAt || bottle.rejectedAt ? 
                        Math.round((new Date(bottle.approvedAt || bottle.rejectedAt) - new Date(bottle.scannedAt)) / 1000 / 60) : null,
                    adminActions: activities.length,
                    lastActivity: activities[0]?.timestamp || bottle.scannedAt
                };
            })
        );

        res.json({
            success: true,
            bottles: bottleHistories,
            pagination: {
                currentPage: page,
                totalPages: Math.ceil(totalBottles / limit),
                totalBottles,
                limit,
                hasNext: page < Math.ceil(totalBottles / limit),
                hasPrev: page > 1
            }
        });

    } catch (error) {
        console.error('All bottles history error:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

// 📊 ANALYTICS - Bottle processing analytics
router.get('/bottle-analytics', adminAuth, async (req, res) => {
    try {
        const days = parseInt(req.query.days) || 30;
        const startDate = new Date();
        startDate.setDate(startDate.getDate() - days);

        const analytics = await Bottle.aggregate([
            { $match: { scannedAt: { $gte: startDate } } },
            {
                $group: {
                    _id: null,
                    totalBottles: { $sum: 1 },
                    completedBottles: {
                        $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] }
                    },
                    rejectedBottles: {
                        $sum: { $cond: [{ $eq: ["$status", "rejected"] }, 1, 0] }
                    },
                    pendingBottles: {
                        $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] }
                    },
                    totalReward: {
                        $sum: { $cond: [{ $eq: ["$status", "completed"] }, "$reward", 0] }
                    }
                }
            }
        ]);

        const dailyStats = await Bottle.aggregate([
            { $match: { scannedAt: { $gte: startDate } } },
            {
                $group: {
                    _id: {
                        date: { $dateToString: { format: "%Y-%m-%d", date: "$scannedAt" } }
                    },
                    scanned: { $sum: 1 },
                    completed: {
                        $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] }
                    },
                    rejected: {
                        $sum: { $cond: [{ $eq: ["$status", "rejected"] }, 1, 0] }
                    },
                    revenue: {
                        $sum: { $cond: [{ $eq: ["$status", "completed"] }, "$reward", 0] }
                    }
                }
            },
            { $sort: { "_id.date": 1 } }
        ]);

        const result = analytics[0] || {
            totalBottles: 0,
            completedBottles: 0,
            rejectedBottles: 0,
            pendingBottles: 0,
            totalReward: 0
        };

        res.json({
            success: true,
            analytics: {
                summary: {
                    ...result,
                    completionRate: result.totalBottles > 0 ? 
                        ((result.completedBottles / result.totalBottles) * 100).toFixed(1) : 0,
                    rejectionRate: result.totalBottles > 0 ? 
                        ((result.rejectedBottles / result.totalBottles) * 100).toFixed(1) : 0
                },
                dailyBreakdown: dailyStats.map(day => ({
                    date: day._id.date,
                    scanned: day.scanned,
                    completed: day.completed,
                    rejected: day.rejected,
                    pending: day.scanned - day.completed - day.rejected,
                    revenue: day.revenue,
                    completionRate: day.scanned > 0 ? 
                        ((day.completed / day.scanned) * 100).toFixed(1) : 0
                })),
                period: `Last ${days} days`
            }
        });

    } catch (error) {
        console.error('Analytics error:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

module.exports = router;
