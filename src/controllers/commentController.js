const Comment = require('../models/Comment');
const { canModerate, isAdmin } = require('../config/roles');
const World = require('../models/World');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const { flagDeletedTarget } = require('./reportController');
const { recordSignal } = require('../utils/recordSignal');
const { validationResult } = require('express-validator');
const { resolverFor } = require('../utils/feedbackTargets');

/**
 * A comment with the links of its text resolved for its reader.
 * @param {Object} comment - A comment as the model returns it
 * @param {function(string): Array<Object>} targetsOf - From `resolverFor`
 * @returns {Object} The comment with `targets`
 */
const withTargets = (comment, targetsOf) => ({ ...comment, targets: targetsOf(comment.content) });

/**
 * @desc    Get all comments for a world
 * @route   GET /api/worlds/:worldId/comments
 * @access  Public
 */
exports.getComments = async (req, res, next) => {
  try {
    // Check if world exists
    const world = World.findById(req.params.worldId);
    // Comments follow the listing: hidden while it is quarantined, back when it is released. Same 404,
    // so the thread is not a side door onto something out of circulation.
    if (!world || !World.isVisibleTo(world, req.user)) {
      return res.status(404).json({
        success: false,
        error: 'World not found'
      });
    }

    // Extract query parameters
    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 10;

    // Get comments
    const result = Comment.getByWorldId(req.params.worldId, {
      page,
      limit
    });

    const targetsOf = resolverFor(result.comments.map((comment) => comment.content), req.user);

    res.status(200).json({
      success: true,
      count: result.comments.length,
      pagination: result.pagination,
      total: result.total,
      data: result.comments.map((comment) => withTargets(comment, targetsOf))
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Get single comment
 * @route   GET /api/comments/:id
 * @access  Public
 */
exports.getComment = async (req, res, next) => {
  try {
    const comment = Comment.findByIdWithAuthor(req.params.id);

    // A comment follows its listing: the same 404 as the thread, so an id is no side door.
    if (!comment || !World.isVisibleTo(World.findById(comment.world_id), req.user)) {
      return res.status(404).json({
        success: false,
        error: 'Comment not found'
      });
    }

    res.status(200).json({
      success: true,
      data: comment
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Create new comment
 * @route   POST /api/worlds/:worldId/comments
 * @access  Private
 */
exports.createComment = async (req, res, next) => {
  try {
    // Check for validation errors
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array()
      });
    }

    // Check if world exists
    const world = World.findById(req.params.worldId);
    if (!world) {
      return res.status(404).json({
        success: false,
        error: 'World not found'
      });
    }

    // Check if user is suspended
    if (req.user.status === 'suspended') {
      return res.status(403).json({
        success: false,
        error: 'Suspended users cannot post comments'
      });
    }

    // Nobody comments on something in quarantine, admins and the author included: it is out of
    // circulation while it is fixed, and a thread growing underneath it would outlive the listing.
    if (world.quarantined_at) {
      return res.status(403).json({
        success: false,
        error: 'This is quarantined and cannot be commented on'
      });
    }

    // An unlisted listing is as absent to the room here as on a read: a comment that landed would say
    // it exists. Its author and staff comment as normal.
    if (!World.isVisibleTo(world, req.user)) {
      return res.status(404).json({
        success: false,
        error: 'World not found'
      });
    }

    // Extract data from request body
    const { content } = req.body;

    // Create comment
    const comment = Comment.create({
      content,
      world_id: req.params.worldId,
      author_id: req.user.id
    });

    recordSignal(req, req.user.id, 'comment');

    res.status(201).json({
      success: true,
      data: withTargets(comment, resolverFor([comment.content], req.user))
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Update comment
 * @route   PUT /api/comments/:id
 * @access  Private
 */
exports.updateComment = async (req, res, next) => {
  try {
    // Check for validation errors
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array()
      });
    }

    // Get comment
    let comment = Comment.findById(req.params.id);

    if (!comment) {
      return res.status(404).json({
        success: false,
        error: 'Comment not found'
      });
    }

    // Check if user is suspended and not an admin
    if (req.user.status === 'suspended' && !isAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        error: 'Suspended users cannot update comments'
      });
    }

    // Its author and nobody else. Moderation reaches as far as taking a comment down and stops there:
    // rewriting somebody's words would leave their name signed to a sentence they never wrote.
    if (comment.author_id !== req.user.id) {
      return res.status(403).json({
        success: false,
        error: 'Not authorized to update this comment'
      });
    }

    // Extract data from request body
    const { content } = req.body;

    // Update comment
    comment = Comment.update(req.params.id, {
      content
    });

    res.status(200).json({
      success: true,
      data: withTargets(comment, resolverFor([comment.content], req.user))
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Delete comment
 * @route   DELETE /api/comments/:id
 * @access  Private
 */
exports.deleteComment = async (req, res, next) => {
  try {
    // Get comment
    const comment = Comment.findById(req.params.id);

    if (!comment) {
      return res.status(404).json({
        success: false,
        error: 'Comment not found'
      });
    }

    // Get world to check if user is world owner
    const world = World.findById(comment.world_id);
    
    // Its author, the owner of what it was left on, or a moderator who may reach its author.
    if (
      comment.author_id !== req.user.id &&
      world.author_id !== req.user.id &&
      !canModerate(req.user, User.findById(comment.author_id))
    ) {
      return res.status(403).json({
        success: false,
        error: 'Not authorized to delete this comment'
      });
    }

    // Delete comment
    Comment.delete(req.params.id);

    // Deleting your own comment neither punishes nor absolves: any open report on it stays open, flagged,
    // with the snapshot of what was said. Staff deleting it is a moderation act they will resolve, so
    // only the author's own removal needs saying.
    if (comment.author_id === req.user.id) flagDeletedTarget('comment', comment.id);

    // The text goes into the entry: once the row is gone, "a comment was deleted" answers nothing, and
    // knowing what was removed is the reason to keep a log at all.
    AuditLog.tryRecord({
      action: 'comment_deleted',
      actor: req.user,
      targetUser: comment.author_id === req.user.id ? null : User.findById(comment.author_id),
      targetKind: 'comment',
      targetName: world ? world.name : null,
      snippet: comment.content
    });

    res.status(200).json({
      success: true,
      data: {}
    });
  } catch (error) {
    next(error);
  }
};
