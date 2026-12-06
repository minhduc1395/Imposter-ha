// Kết nối tới Supabase. Khoá "publishable" được phép công khai:
// client chỉ gọi được các hàm imp_* và mọi bảng đều khoá bằng RLS.
window.IMPOSTER_CONFIG = {
  supabaseUrl: '',
  supabaseKey: ''
};
