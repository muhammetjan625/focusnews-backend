const mongoose = require('mongoose');

const VARSAYILAN_GORSEL =
  'https://images.unsplash.com/photo-1504711434969-e33886168f5c?w=800';

const HaberSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    link: { type: String, required: true, unique: true, trim: true },
    pubDate: { type: Date, required: true, default: Date.now },
    contentSnippet: { type: String, default: '' },
    source: { type: String, required: true, trim: true },
    category: { type: String, required: true, trim: true, default: 'Gündem' },
    imageUrl: { type: String, default: VARSAYILAN_GORSEL }
  },
  { timestamps: true }
);

HaberSchema.pre('validate', function (next) {
  if (!this.imageUrl || typeof this.imageUrl !== 'string' || !this.imageUrl.trim()) {
    this.imageUrl = VARSAYILAN_GORSEL;
  }
  next();
});

module.exports = mongoose.model('Haber', HaberSchema);