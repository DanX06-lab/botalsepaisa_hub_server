const mongoose = require('mongoose');

// 🔥 FIXED: Create models directly instead of importing from backend
// User Model
const userSchema = new mongoose.Schema({
  name: String,
  email: String,
  phone: String,
  balance: { type: Number, default: 0 },
  totalEarnings: { type: Number, default: 0 },
  bottlesReturned: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now }
});

// QR Scan Request Model
const qrScanRequestSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  qrCode: String,
  qrType: String,
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
  metadata: {
    value: Number,
    scannedAt: Date,
    bottleSize: String,
    originalQRData: String
  },
  adminComment: String,
  processedAt: Date,
  createdAt: { type: Date, default: Date.now }
});

// Transaction Model
const transactionSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  kind: { type: String, enum: ['credit', 'debit'] },
  amount: Number,
  description: String,
  status: { type: String, enum: ['pending', 'completed', 'failed'], default: 'pending' },
  createdAt: { type: Date, default: Date.now }
});

// Bottle Return Model
const bottleReturnSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  count: { type: Number, default: 1 },
  type: String,
  value: Number,
  bottleSize: String,
  createdAt: { type: Date, default: Date.now }
});

// User Stats Model
const userStatsSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  bottlesReturned: { type: Number, default: 0 },
  totalEarnings: { type: Number, default: 0 },
  currentBalance: { type: Number, default: 0 },
  updatedAt: { type: Date, default: Date.now }
});

// Create Models
const User = mongoose.model('User', userSchema);
const QRScanRequest = mongoose.model('QRScanRequest', qrScanRequestSchema);
const Transaction = mongoose.model('Transaction', transactionSchema);
const BottleReturn = mongoose.model('BottleReturn', bottleReturnSchema);
const UserStats = mongoose.model('UserStats', userStatsSchema);

class AdminController {
  // Verify bottle QR and get user details
  async verifyBottle(req, res) {
    try {
      const { qrCode } = req.body;
      
      console.log('🔍 Admin verifying bottle QR:', qrCode);

      // Find pending scan request
      const scanRequest = await QRScanRequest.findOne({
        qrCode: qrCode,
        status: 'pending'
      }).populate('userId', 'name email phone balance bottlesReturned');

      if (!scanRequest) {
        return res.status(404).json({
          success: false,
          message: 'No pending request found for this QR code'
        });
      }

      res.json({
        success: true,
        data: {
          qrCode: scanRequest.qrCode,
          userId: scanRequest.userId._id,
          user: scanRequest.userId,
          bottleSize: scanRequest.metadata?.bottleSize || '500ml',
          reward: scanRequest.metadata?.value || 1.00,
          status: scanRequest.status,
          createdAt: scanRequest.createdAt
        }
      });

    } catch (error) {
      console.error('❌ Verify bottle error:', error);
      res.status(500).json({
        success: false,
        message: 'Failed to verify bottle QR'
      });
    }
  }

  // Approve or reject bottle return
  async approveBottle(req, res) {
    try {
      const { qrCode, userId, action, reason, reward } = req.body;
      
      console.log('👨‍💼 Admin action:', action, 'for QR:', qrCode);

      // Find and update scan request
      const scanRequest = await QRScanRequest.findOneAndUpdate(
        { qrCode: qrCode, status: 'pending' },
        { 
          status: action === 'approve' ? 'approved' : 'rejected',
          adminComment: reason || `${action}d by admin`,
          processedAt: new Date()
        },
        { new: true }
      );

      if (!scanRequest) {
        return res.status(404).json({
          success: false,
          message: 'Scan request not found or already processed'
        });
      }

      if (action === 'approve') {
        // Create transaction
        await Transaction.create({
          userId: userId,
          kind: 'credit',
          amount: reward || 1.00,
          description: 'Admin approved bottle return',
          status: 'completed'
        });

        // Update user balance
        await User.findByIdAndUpdate(userId, {
          $inc: { 
            balance: reward || 1.00,
            totalEarnings: reward || 1.00,
            bottlesReturned: 1
          }
        });

        // Create bottle return record
        await BottleReturn.create({
          userId: userId,
          count: 1,
          type: 'admin_verified',
          value: reward || 1.00
        });

        // Update user stats
        await UserStats.findOneAndUpdate(
          { userId: userId },
          {
            $inc: {
              bottlesReturned: 1,
              totalEarnings: reward || 1.00,
              currentBalance: reward || 1.00
            }
          },
          { upsert: true }
        );

        console.log(`✅ Admin approved: ₹${reward} credited to user ${userId}`);
      }

      // TODO: Send real-time notification to user via main server
      // This would require communication between admin server and main server

      res.json({
        success: true,
        message: `Bottle return ${action}d successfully`,
        data: {
          qrCode: qrCode,
          status: scanRequest.status,
          reward: action === 'approve' ? (reward || 1.00) : 0
        }
      });

    } catch (error) {
      console.error('❌ Approve bottle error:', error);
      res.status(500).json({
        success: false,
        message: `Failed to ${req.body.action} bottle return`
      });
    }
  }

  // Get pending requests for admin dashboard
  async getPendingRequests(req, res) {
    try {
      const requests = await QRScanRequest.find({ status: 'pending' })
        .populate('userId', 'name email phone balance')
        .sort({ createdAt: -1 })
        .limit(20);

      res.json({
        success: true,
        data: requests
      });

    } catch (error) {
      console.error('❌ Get pending requests error:', error);
      res.status(500).json({
        success: false,
        message: 'Failed to fetch pending requests'
      });
    }
  }

  // Get recent verifications for admin QR scanner
  async getRecentVerifications(req, res) {
    try {
      const verifications = await QRScanRequest.find({
        status: { $in: ['approved', 'rejected'] }
      })
        .populate('userId', 'name email')
        .sort({ processedAt: -1 })
        .limit(10);

      res.json({
        success: true,
        data: verifications
      });

    } catch (error) {
      console.error('❌ Get recent verifications error:', error);
      res.status(500).json({
        success: false,
        message: 'Failed to fetch recent verifications'
      });
    }
  }

  // Get dashboard statistics
  async getDashboardStats(req, res) {
    try {
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const stats = await Promise.all([
        QRScanRequest.countDocuments({ status: 'pending' }),
        QRScanRequest.countDocuments({ 
          status: 'approved',
          processedAt: { $gte: today }
        }),
        User.countDocuments(),
        QRScanRequest.countDocuments({ status: 'approved' })
      ]);

      res.json({
        success: true,
        data: {
          pendingRequests: stats[0],
          approvedToday: stats[1],
          totalUsers: stats[2],
          totalApproved: stats[3]
        }
      });

    } catch (error) {
      console.error('❌ Dashboard stats error:', error);
      res.status(500).json({
        success: false,
        message: 'Failed to fetch dashboard statistics'
      });
    }
  }
}

module.exports = new AdminController();
